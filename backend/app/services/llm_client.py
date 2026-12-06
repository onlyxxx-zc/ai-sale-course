# -*- coding: utf-8 -*-
"""
统一 LLM 客户端解析与向量数据库方言辅助
兼容 DeepSeek / OpenAI / 火山方舟 Ark / 阿里 DashScope
"""
from typing import Optional, Tuple, Dict, Any

from app.config import get_settings
from app.models.chat import HAS_PGVECTOR


def get_llm_extra_body(base_url: Optional[str]) -> Optional[Dict[str, Any]]:
    """
    火山方舟推理模型（如 deepseek-v4-1-flash-economy）默认开启深度思考。
    在需要结构化 JSON / 快速问答 / 分类评分场景下关闭 thinking，
    避免 reasoning_content 挤占 max_tokens 导致 content 为空。
    """
    settings = get_settings()
    if settings.llm_disable_thinking and base_url and "volces.com" in base_url.lower():
        return {"thinking": {"type": "disabled"}}
    return None


def resolve_llm_config() -> Optional[Tuple[str, str, str]]:
    """
    解析主 LLM 配置，返回 (api_key, base_url, model)。
    优先级：
      1. DEEPSEEK_API_KEY + DEEPSEEK_BASE_URL + DEEPSEEK_MODEL（含火山方舟 LLM）
      2. OPENAI_API_KEY + OPENAI_BASE_URL + OPENAI_MODEL
      3. 仅当 ARK_BASE_URL 为阿里 DashScope 兼容接口时回退到 qwen-plus
         （避免误把火山方舟多模态 Embedding Key 当作文本 LLM Key 使用）
    """
    settings = get_settings()
    if settings.deepseek_api_key:
        return (
            settings.deepseek_api_key,
            settings.deepseek_base_url,
            settings.deepseek_model or "deepseek-chat",
        )
    if settings.openai_api_key:
        return (
            settings.openai_api_key,
            settings.openai_base_url,
            settings.openai_model or "gpt-4o-mini",
        )
    if (
        settings.ark_api_key
        and settings.ark_base_url
        and "dashscope" in settings.ark_base_url.lower()
    ):
        return (settings.ark_api_key, settings.ark_base_url, "qwen-plus")
    return None


def create_llm_client():
    """
    创建 OpenAI 兼容客户端，返回 (client, model, extra_body)。
    未配置任何可用 LLM Key 时返回 (None, None, None)。
    """
    cfg = resolve_llm_config()
    if not cfg:
        return None, None, None
    api_key, base_url, model = cfg
    from openai import OpenAI
    client = OpenAI(api_key=api_key, base_url=base_url)
    return client, model, get_llm_extra_body(base_url)


def supports_pgvector_sql(db_session) -> bool:
    """
    判断当前数据库连接是否真正为 PostgreSQL + pgvector。
    避免本地运行在 SQLite 且环境安装了 pgvector 包时执行 `<=> CAST(... AS vector)` 报错。
    """
    if not HAS_PGVECTOR or db_session is None:
        return False
    bind = getattr(db_session, "bind", None)
    if bind is None:
        return False
    dialect = getattr(bind, "dialect", None)
    return getattr(dialect, "name", "") == "postgresql"
