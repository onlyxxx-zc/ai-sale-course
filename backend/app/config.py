# -*- coding: utf-8 -*-
"""
应用配置
"""
from pydantic_settings import BaseSettings
from functools import lru_cache
from secrets import token_urlsafe
from pydantic import Field
from typing import Literal
import os


class Settings(BaseSettings):
    """应用设置"""
    
    # 在 .env 里设置 DATABASE_URL 以连接启用密码认证的数据库。
    database_url: str = "postgresql://postgres@localhost:5434/aiwxchat"
    
    # OpenAI 配置
    openai_api_key: str = ""
    openai_base_url: str = "https://api.openai.com/v1"
    openai_model: str = "gpt-4o-mini"
    
    # DeepSeek / 兼容 OpenAI 协议的主 LLM 配置（如火山方舟）
    deepseek_api_key: str = ""
    deepseek_base_url: str = "https://api.deepseek.com/v1"
    deepseek_model: str = "deepseek-chat"
    llm_disable_thinking: bool = True
    
    # 云端 Embedding API（DashScope / 火山方舟，兼容 OpenAI 及多模态向量接口）
    ark_api_key: str = ""
    ark_embedding_model: str = "text-embedding-v3"
    ark_base_url: str = "https://dashscope.aliyuncs.com/compatible-mode/v1"
    ark_embedding_dimensions: int = 1024
    
    # 豆包视觉理解模型（火山方舟）
    ark_vision_api_key: str = ""  # 火山方舟独立 API Key（与 DashScope 的 ark_api_key 不同）
    ark_vision_model: str = "ep-20260325211910-2s55z"
    ark_vision_base_url: str = "https://ark.cn-beijing.volces.com/api/v3"
    
    # 微信数据库路径（默认与 docker-compose 挂载源保持一致）
    wechat_db_path: str = "../Msg/Msg"
    
    # 微信语音文件路径
    voice_file_path: str = "../FileStorage/Voice"
    weflow_asr_model_dir: str = ""  # 本地 SenseVoice 模型目录（可选）
    
    # 火山引擎 OSS (TOS) 配置
    tos_access_key: str = ""
    tos_secret_key: str = ""
    tos_endpoint: str = ""        # e.g. https://tos-cn-beijing.volces.com
    tos_region: str = "cn-beijing"
    tos_bucket: str = ""
    tos_path_prefix: str = ""   # TOS 路径前缀，区分环境（如 dev/ prod/）
    
    # RAG 检索配置
    rag_article_similarity_threshold: float = 0.55   # knowledge_articles 最低相似度
    rag_chunk_similarity_threshold: float = 0.40     # knowledge_chunks 最低相似度
    rag_llm_max_tokens: int = 1500                   # LLM 回答最大 token 数
    rag_context_max_chars: int = 6000                 # 拼给 LLM 的上下文最大字符数
    
    # 知识库构建配置
    chunk_time_window_seconds: int = 300             # 切片时间窗口（秒）
    chunk_min_messages: int = 3                      # 最少消息数
    chunk_max_messages: int = 30                     # 最多消息数
    chunk_min_content_length: int = 80               # chunk 最低字数门槛
    chunk_min_quality_score: float = 0.4             # chunk 最低质量分（0~1）
    
    # JWT 认证配置
    jwt_secret_key: str = Field(default_factory=lambda: token_urlsafe(48))
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 30
    refresh_token_expire_days: int = 7
    
    # 服务配置
    api_host: str = "0.0.0.0"
    api_port: int = 8000
    debug: bool = True
    app_env: str = "dev"       # dev / prod，区分本地和线上环境
    backend_mode: Literal["legacy", "pilot", "hub"] = "legacy"
    workspace_super_admin_user_id: int | None = None
    training_hub_url: str = ""
    training_bridge_key: str = ""
    hub_model_base_url: str = ""
    hub_model_key: str = ""
    hub_model_name: str = ""
    hub_model_protocol: Literal["chat_completions", "responses"] = "chat_completions"
    hub_embedding_url: str = ""
    hub_embedding_model: str = ""
    hub_embedding_key: str = ""
    hub_vector_min_similarity: float = 0.48
    hub_media_local_dir: str = ""  # Isolated local integration environment; production uses TOS.
    hub_media_source_hosts: str = ""  # Comma-separated exact HTTPS hostnames.
    
    class Config:
        env_file = ".env"
        env_file_encoding = "utf-8"
        extra = "ignore"


@lru_cache()
def get_settings() -> Settings:
    """获取配置单例"""
    return Settings()
