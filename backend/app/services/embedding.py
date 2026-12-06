# -*- coding: utf-8 -*-
"""
Embedding 服务
兼容标准 OpenAI / DashScope `/embeddings` 接口，
以及火山方舟多模态向量 `/embeddings/multimodal` 接口（如 doubao-embedding-vision-251215）。
内置 HTTP 连接池复用、并发批处理与超时自动重试，避免偶发网络抖动导致长时间卡死。
"""
import time
from concurrent.futures import ThreadPoolExecutor
from typing import List, Optional
import requests
from requests.adapters import HTTPAdapter

from app.config import get_settings


class EmbeddingService:
    """云端 Embedding 服务（兼容 DashScope 与火山方舟多模态向量接口）"""

    def __init__(self):
        self._session = requests.Session()
        adapter = HTTPAdapter(pool_connections=12, pool_maxsize=12)
        self._session.mount("https://", adapter)
        self._session.mount("http://", adapter)

    @staticmethod
    def _is_multimodal_endpoint(base_url: str, model: str) -> bool:
        lower_url = (base_url or "").lower()
        lower_model = (model or "").lower()
        return (
            lower_url.endswith("/embeddings/multimodal")
            or "/embeddings/multimodal" in lower_url
            or "embedding-vision" in lower_model
        )

    def _post_with_retry(
        self,
        url: str,
        payload: dict,
        headers: dict,
        max_attempts: int = 3,
    ) -> requests.Response:
        last_exc: Optional[Exception] = None
        for attempt in range(1, max_attempts + 1):
            try:
                response = self._session.post(
                    url,
                    json=payload,
                    headers=headers,
                    timeout=(5, 12),
                )
                if response.status_code in (429, 500, 502, 503, 504) and attempt < max_attempts:
                    time.sleep(0.4 * attempt)
                    continue
                return response
            except (requests.exceptions.Timeout, requests.exceptions.ConnectionError) as exc:
                last_exc = exc
                print(
                    f"[WARN] Cloud Embedding network retry ({attempt}/{max_attempts}): {exc}"
                )
                if attempt < max_attempts:
                    time.sleep(0.4 * attempt)
                    continue
                raise
        if last_exc:
            raise last_exc
        raise RuntimeError("Cloud Embedding request failed")

    def _embed_multimodal_single(
        self,
        url: str,
        headers: dict,
        model: str,
        dimensions: Optional[int],
        text: str,
    ) -> List[float]:
        payload: dict = {
            "model": model,
            "input": [{"type": "text", "text": text}],
        }
        if dimensions and dimensions > 0:
            payload["dimensions"] = dimensions

        response = self._post_with_retry(url, payload, headers)
        if response.status_code != 200:
            error_detail = response.text[:500]
            print(f"[ERROR] Cloud Multimodal Embedding failed (HTTP {response.status_code}): {error_detail}")
            raise RuntimeError(f"Cloud Embedding API error: {response.status_code} - {error_detail}")

        data = response.json()
        raw_data = data.get("data")
        if isinstance(raw_data, dict) and "embedding" in raw_data:
            return raw_data["embedding"]
        if isinstance(raw_data, list) and raw_data and "embedding" in raw_data[0]:
            return raw_data[0]["embedding"]
        raise RuntimeError(f"Unexpected Multimodal Embedding response format: {str(data)[:300]}")

    def embed_texts(self, texts: List[str]) -> List[List[float]]:
        """批量生成文本向量"""
        if not texts:
            return []

        settings = get_settings()
        if not settings.ark_api_key or not settings.ark_embedding_model:
            raise RuntimeError(
                "未配置云端 Embedding API，请设置 ARK_API_KEY 和 ARK_EMBEDDING_MODEL"
            )

        base_url = settings.ark_base_url.rstrip("/")
        model = settings.ark_embedding_model
        headers = {
            "Authorization": f"Bearer {settings.ark_api_key}",
            "Content-Type": "application/json",
        }

        # 火山方舟多模态向量接口：每条文本独立请求，多条时使用连接池 + 线程池并发
        if self._is_multimodal_endpoint(base_url, model):
            url = (
                base_url
                if base_url.endswith("/embeddings/multimodal")
                else f"{base_url}/embeddings/multimodal"
            )
            dimensions = getattr(settings, "ark_embedding_dimensions", 1024)
            if len(texts) == 1:
                emb = self._embed_multimodal_single(url, headers, model, dimensions, texts[0])
                return [emb]

            max_workers = min(6, len(texts))
            with ThreadPoolExecutor(max_workers=max_workers) as pool:
                futures = [
                    pool.submit(self._embed_multimodal_single, url, headers, model, dimensions, t)
                    for t in texts
                ]
                all_embeddings = [f.result() for f in futures]

            if all_embeddings:
                print(
                    f"[INFO] Using Cloud Multimodal Embedding "
                    f"(model={model}, count={len(all_embeddings)}, dim={len(all_embeddings[0])})"
                )
            return all_embeddings

        # 标准 OpenAI / DashScope 兼容批量接口
        url = base_url if base_url.endswith("/embeddings") else f"{base_url}/embeddings"
        all_embeddings: List[List[float]] = []
        batch_size = 16
        for i in range(0, len(texts), batch_size):
            batch = texts[i : i + batch_size]
            payload = {
                "model": model,
                "input": batch,
            }

            response = self._post_with_retry(url, payload, headers)

            if response.status_code != 200:
                error_detail = response.text[:500]
                print(f"[ERROR] Cloud Embedding failed (HTTP {response.status_code}): {error_detail}")
                raise RuntimeError(f"Cloud Embedding API error: {response.status_code} - {error_detail}")

            data = response.json()
            batch_embeddings = [item["embedding"] for item in data["data"]]
            all_embeddings.extend(batch_embeddings)

            if i == 0 and batch_embeddings:
                dim = len(batch_embeddings[0])
                print(f"[INFO] Using Cloud Embedding (model={model}, dim={dim})")

        return all_embeddings

    def embed_text(self, text: str) -> List[float]:
        """生成单个文本向量"""
        results = self.embed_texts([text])
        return results[0] if results else []


# 单例
_embedding_service: Optional[EmbeddingService] = None


def get_embedding_service() -> EmbeddingService:
    """获取 Embedding 服务单例"""
    global _embedding_service
    if _embedding_service is None:
        _embedding_service = EmbeddingService()
    return _embedding_service
