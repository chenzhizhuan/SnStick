"""访问认证 API。

端点:
  GET  /api/auth/status        — 是否已设密码、当前会话是否有效
  POST /api/auth/setup         — 首次设置密码(仅限本机回环)
  POST /api/auth/login         — 登录(密码 → 会话 token, 含限流)
  POST /api/auth/logout        — 注销当前会话
  POST /api/auth/change-password — 改密码(需已登录)

agti 账号互通 (服务端形态, 启用时额外提供):
  POST /api/auth/identity/login — 用户名+密码登录(含双层限流)
  GET  /api/auth/me             — 当前身份信息(user_id/roles)
  (logout 复用; change-password 仅单密码模式)

安全:
  - setup 端点仅限本机回环；容器和远程部署通过 AUTH_PASSWORD 预置。
    否则黑客可比用户更早扫到域名, 抢先设密码, 反客为主。
  - login 限流: 同一来源 IP 连续失败 5 次, 锁 5 分钟(内存计数)。
  - 会话 token 通过 HttpOnly cookie 下发, 前端无需手动管理。
"""
from __future__ import annotations

import logging
import time
from collections import defaultdict
from threading import Lock
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field

from app.services import auth, audit, identity_auth
from app.services.api_gateway import is_local_network as _is_local_network
from app.services.api_gateway import is_loopback as _is_loopback

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/auth", tags=["auth"])

COOKIE_NAME = "tf_session"
_COOKIE_MAX_AGE = 30 * 24 * 3600  # 与 SESSION_TTL 一致

# 限流: { ip: (fail_count, lock_until_ts) }
_fail_counter: dict[str, tuple[int, float]] = defaultdict(lambda: (0, 0.0))
_fail_lock = Lock()
_MAX_FAILS = 5
_LOCK_SECONDS = 300


def _client_ip(request: Request) -> str:
    """取真实客户端 IP。

    安全关键: 仅当直连 peer(request.client.host)本身是回环/内网地址
    (即请求确实经过同机/内网的可信反代)时, 才采信 X-Forwarded-For。
    反代会把真实对端 IP 追加在 X-Forwarded-For 最右侧, 必须从右向左解析:
    先取首个非内网 IP(防公网攻击者在最左端伪造 127.0.0.1 绕过门禁或轮换 IP
    绕过登录限流); 若全为内网 IP, 取首个非回环内网 IP(防局域网客户端冒充本机回环)。
    """
    direct = request.client.host if request.client else ""
    xff = request.headers.get("x-forwarded-for")
    if xff and direct and _is_local_network(direct):
        hops = [h.strip() for h in xff.split(",") if h.strip()]
        if hops:
            for hop in reversed(hops):
                if not _is_local_network(hop):
                    return hop
            for hop in reversed(hops):
                if not _is_loopback(hop):
                    return hop
            return hops[-1]
    return direct or "unknown"


def is_cross_origin_request(
    request: Request,
    allowed_origins: tuple[str, ...] | list[str] = (),
) -> bool:
    """判断浏览器请求是否来自非同源/跨站上下文。"""
    origin = (request.headers.get("origin") or "").strip()
    if origin:
        if origin in allowed_origins:
            return False
        if urlsplit(origin).netloc != (request.headers.get("host") or ""):
            return True
    if request.headers.get("sec-fetch-site") == "cross-site":
        return not (origin and origin in allowed_origins)
    return False


def require_management(request: Request) -> None:
    """高危管理操作统一门禁 (代码/插件写入、密钥导出、备份恢复、Token 管理、目录删除)。

    与只读/业务接口不同, 高危操作不接受 API Token, 拒绝跨站来源,
    且未设密码时仅允许本机回环同源访问 (局域网须先设密码并登录)。
    """
    if request.headers.get("authorization"):
        raise HTTPException(403, "管理操作仅供面板管理会话使用")
    origin = (request.headers.get("origin") or "").strip()
    if origin and urlsplit(origin).netloc != (request.headers.get("host") or ""):
        raise HTTPException(403, "管理操作需要同源访问")
    if request.headers.get("sec-fetch-site") == "cross-site":
        raise HTTPException(403, "拒绝跨站管理请求")
    # agti 账号互通形态: 与 auth_middleware 同口径, 用身份会话校验 (角色门禁由各端点 require_perm 承接)
    from app.identity import pool as identity_pool

    if identity_pool.is_enabled():
        from app.services import identity_auth

        token = request.cookies.get(COOKIE_NAME, "")
        if not (token and identity_auth.is_valid_session(token)):
            raise HTTPException(401, "请先登录")
        return
    if auth.is_configured():
        if not auth.is_valid_session(request.cookies.get(COOKIE_NAME, "")):
            raise HTTPException(401, "请先登录")
    elif not _is_local_setup(request):
        raise HTTPException(403, "请先设置访问密码并登录，或通过本机访问此管理功能")


def _check_login_rate_limit(ip: str) -> None:
    """登录失败限流检查, 触发则抛 429。锁定过期后重置计数(重新给 5 次机会)。"""
    with _fail_lock:
        count, until = _fail_counter.get(ip, (0, 0.0))
        now = time.time()
        if until > now:
            wait = int(until - now)
            raise HTTPException(
                status_code=429,
                detail=f"登录失败次数过多, 请 {wait} 秒后重试",
            )
        if until and until <= now:
            # 锁定已过期: 清除旧计数, 否则之后每失败一次都会立刻再锁 5 分钟
            _fail_counter.pop(ip, None)


def _record_login_fail(ip: str) -> None:
    """记录一次登录失败, 达阈值则锁定。"""
    with _fail_lock:
        # 防内存膨胀: 条目过多时清掉已过锁定期的记录
        if len(_fail_counter) > 1000:
            now = time.time()
            for stale in [k for k, (_, u) in _fail_counter.items() if u <= now]:
                _fail_counter.pop(stale, None)
        count, until = _fail_counter.get(ip, (0, 0.0))
        count += 1
        if count >= _MAX_FAILS:
            until = time.time() + _LOCK_SECONDS
            logger.warning("auth login locked for %s after %d fails", ip, count)
        _fail_counter[ip] = (count, until)


def _clear_login_fails(ip: str) -> None:
    """登录成功后清除该 IP 的失败计数。"""
    with _fail_lock:
        _fail_counter.pop(ip, None)


# ================================================================
# 端点
# ================================================================

class PasswordIn(BaseModel):
    password: str = Field(min_length=6, max_length=128)


class LoginIn(BaseModel):
    password: str = Field(min_length=1, max_length=128)


class ChangePasswordIn(BaseModel):
    old_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=6, max_length=128)


@router.get("/status")
def auth_status(request: Request) -> dict:
    """认证状态: 是否已设密码 + 当前请求是否已登录。

    互通形态 (AGTI_DSN 已配置): authenticated 必须用身份会话校验,
    不能沿用单密码会话表 —— 旧单密码 cookie 在互通下已失效,
    若仍按旧表判定为已登录, 前端会误跳面板形成重定向循环。
    """
    token = request.cookies.get(COOKIE_NAME)
    if _identity_enabled():
        return {
            "configured": auth.is_configured(),
            "authenticated": bool(token and identity_auth.is_valid_session(token)),
        }
    return {
        "configured": auth.is_configured(),
        "authenticated": bool(token and auth.is_valid_session(token)),
    }


def _is_local_setup(request: Request) -> bool:
    return bool(request.client and _is_loopback(request.client.host)
                and _is_loopback(request.url.hostname) and _is_loopback(_client_ip(request)))


@router.post("/setup")
def setup_password(req: PasswordIn, request: Request) -> dict:
    """首次设置访问密码。仅限本机回环同源请求。

    若已设置过密码, 返回 409(改密码走 /change-password)。
    """
    if is_cross_origin_request(request):
        raise HTTPException(status_code=403, detail="首次设置密码需要同源访问")
    client_ip = _client_ip(request)
    if not _is_local_setup(request):
        logger.warning("setup rejected from non-local ip: %s", client_ip)
        raise HTTPException(
            status_code=403,
            detail="请通过服务器本机回环地址设置密码；Docker 或远程部署请预置 AUTH_PASSWORD",
        )

    if not auth.initialize_password(req.password):
        raise HTTPException(status_code=409, detail="密码已设置,如需修改请登录后使用改密码功能")

    logger.info("access password set up from %s", client_ip)
    return {"ok": True, "configured": True}


@router.post("/login")
def login(req: LoginIn, request: Request, response: Response) -> dict:
    """登录: 密码 → 会话 token(写 HttpOnly cookie)。含失败限流。"""
    ip = _client_ip(request)
    _check_login_rate_limit(ip)

    if not auth.is_configured():
        raise HTTPException(status_code=409, detail="尚未设置访问密码")

    token = auth.verify_and_create_session(req.password)
    if not token:
        _record_login_fail(ip)
        raise HTTPException(status_code=401, detail="密码错误")

    _clear_login_fails(ip)
    # HttpOnly: 防 XSS 窃取; SameSite=Lax: 防 CSRF; Path=/: 全站生效
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=_COOKIE_MAX_AGE,
        httponly=True,
        samesite="lax",
        path="/",
        secure=False,  # 自托管可能无 HTTPS, 不强制 secure(建议反代加 HTTPS)
    )
    return {"ok": True, "authenticated": True}


@router.post("/logout")
def logout(request: Request, response: Response) -> dict:
    """注销当前会话。"""
    token = request.cookies.get(COOKIE_NAME)
    if token:
        auth.revoke_session(token)
    response.delete_cookie(key=COOKIE_NAME, path="/")
    return {"ok": True}


@router.post("/change-password")
def change_password(req: ChangePasswordIn, request: Request) -> dict:
    """修改密码: 需验证旧密码, 成功后所有会话失效(含当前, 需重新登录)。"""
    token = request.cookies.get(COOKIE_NAME)
    if not (token and auth.is_valid_session(token)):
        raise HTTPException(status_code=401, detail="请先登录")

    if not auth.is_configured():
        raise HTTPException(status_code=409, detail="尚未设置访问密码")

    ip = _client_ip(request)
    _check_login_rate_limit(ip)

    # 验证旧密码
    new_token = auth.verify_and_create_session(req.old_password)
    if not new_token:
        _record_login_fail(ip)
        raise HTTPException(status_code=401, detail="旧密码错误")
    # 临时 token 用完即弃
    auth.revoke_session(new_token)
    _clear_login_fails(ip)

    # 改密码(set_password 会清空所有会话)
    auth.set_password(req.new_password)
    return {"ok": True, "message": "密码已修改, 请重新登录"}


# ================================================================
# agti 账号互通 (服务端形态)
# ================================================================
# 仅在配置了 AGTI_DSN 时启用 (桌面版 / 未互通部署不暴露这些端点逻辑)。


class IdentityLoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


def _identity_enabled() -> bool:
    from app.identity import pool as identity_pool

    return identity_pool.is_enabled()


def _set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=_COOKIE_MAX_AGE,
        httponly=True,
        samesite="lax",
        path="/",
        secure=False,
    )


@router.post("/identity/login")
async def identity_login(
    req: IdentityLoginIn, request: Request, response: Response
) -> dict:
    """用户名+密码登录 (agti 账号互通)。含账号+IP 双层限流。"""
    if not _identity_enabled():
        raise HTTPException(status_code=404, detail="账号互通未启用")

    ip = _client_ip(request)
    try:
        identity_auth.check_login_rate_limit(req.username, ip)
    except identity_auth._RateLimitError as e:
        audit.login_locked(req.username, ip, wait=e.wait)
        raise HTTPException(
            status_code=429,
            detail=f"登录失败次数过多, 请 {e.wait} 秒后重试",
        ) from None

    try:
        token = await identity_auth.login(req.username, req.password)
    except Exception as e:
        # 身份库不可用 → 503 (区别于密码错误 401)
        logger.warning("identity login error: %s", e)
        raise HTTPException(status_code=503, detail="身份服务暂不可用, 请稍后重试") from None

    if not token:
        identity_auth.record_login_fail(req.username, ip)
        audit.login_fail(req.username, ip, reason="bad credentials")
        raise HTTPException(status_code=401, detail="用户名或密码错误")

    identity_auth.clear_login_fails(req.username, ip)
    audit.login_ok(req.username, ip)
    _set_session_cookie(response, token)
    return {"ok": True, "authenticated": True}


@router.get("/me")
async def identity_me(request: Request, refresh: bool = Query(default=False)) -> dict:
    """当前登录身份 (agti 互通形态)。未登录 → 401。

    v2.3 §3.5「有界陈旧快照」: 默认返回会话快照 (零 DB 查询, DB 抖动零感知)。
    带 ?refresh=1 才触发一次惰性刷新 (快照超 SNAPSHOT_TTL 且身份库可用时重查)。
    返回身份快照 + 解析后的权限点集合 (perms, role_map.yaml 求并集, 含 admin
    通配 *:*:*)。perms 供前端 usePerm 做菜单/按钮过滤, 后端 RequirePerm 仍是
    最终门禁。
    """
    if not _identity_enabled():
        raise HTTPException(status_code=404, detail="账号互通未启用")

    token = request.cookies.get(COOKIE_NAME)
    # 默认零 DB 查询: 仅当显式要求刷新时才走惰性刷新 (SNAPSHOT_TTL 内不查库)
    if token and refresh:
        await identity_auth.refresh_session(token)
    identity = identity_auth.get_identity(token) if token else None
    if not identity:
        raise HTTPException(status_code=401, detail="未登录或会话已过期")
    # 权限点集: 多角色并集, admin 通配 (与 RequirePerm 同一来源)
    from app.identity.permissions import effective_role, role_perms

    return {
        "ok": True,
        "identity": {
            **identity,
            "perms": sorted(role_perms(tuple(identity.get("roles") or ()))),
            # 最有效角色 (多角色取优先级最高者), 供前端展示角色名称
            "effective_role": effective_role(tuple(identity.get("roles") or ())),
        },
    }


@router.post("/identity/logout")
async def identity_logout(request: Request, response: Response) -> dict:
    """注销 agti 会话。"""
    token = request.cookies.get(COOKIE_NAME)
    if token:
        identity = identity_auth.get_identity(token)
        identity_auth.revoke_session(token)
        audit.logout((identity or {}).get("user_name", ""))
    response.delete_cookie(key=COOKIE_NAME, path="/")
    return {"ok": True}
