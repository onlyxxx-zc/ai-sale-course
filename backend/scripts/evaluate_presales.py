import argparse
import json
import sys
from datetime import datetime
from pathlib import Path


BACKEND_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_ROOT))

from app.services.presales import Catalog, DraftRequest, suggest  # noqa: E402


DEFAULT_CASES = BACKEND_ROOT / "evals" / "presales_cases.json"


def evaluate(path: Path) -> tuple[int, list[tuple[str, dict, dict]]]:
    suite = json.loads(path.read_text(encoding="utf-8"))
    now = datetime.fromisoformat(suite["as_of"])
    catalog = Catalog.model_validate(suite["catalog"])
    failures = []
    for case in suite["cases"]:
        request = DraftRequest(question=case["question"], skus=case["skus"],
                               target_sku=case.get("target_sku"), order_context=case.get("order_context", "unknown"))
        draft = suggest(catalog, request, now)
        actual = {
            "intents": sorted(intent.value for intent in draft.intents),
            "resolution": draft.resolution.value,
            "evidence": sorted({f.kind.value for f in draft.evidence}),
        }
        expected = {"intents": sorted(case["intents"]), "resolution": case["resolution"], "evidence": sorted(case["evidence"])}
        if actual != expected:
            failures.append((case["id"], expected, actual))
    return len(suite["cases"]), failures


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the offline presales regression suite.")
    parser.add_argument("--cases", type=Path, default=DEFAULT_CASES)
    args = parser.parse_args()
    total, failures = evaluate(args.cases)
    print(f"Presales: {total - len(failures)}/{total} passed")
    for case_id, expected, actual in failures:
        print(f"FAIL {case_id}: expected={expected}; actual={actual}")
    return int(bool(failures))


if __name__ == "__main__":
    sys.exit(main())
