import argparse
import hashlib
import json
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path

from pydantic import ValidationError


BACKEND_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_ROOT))

from app.services.presales import Catalog, DraftRequest, Intent, OrderContext, Resolution, suggest  # noqa: E402

DEFAULT_MANIFEST = BACKEND_ROOT / "evals" / "presales_public_holdout.json"
DEFAULT_SOURCE = BACKEND_ROOT.parent / "data_raw" / "ecom-inspect" / "ecom-cs" / "test_clean_v2.jsonl"
CONTROL_CATALOG = BACKEND_ROOT / "evals" / "presales_cases.json"


def evaluate(source: Path, manifest_path: Path = DEFAULT_MANIFEST) -> dict:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    with source.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    if digest != manifest["source_sha256"]:
        raise ValueError("The source file does not match the frozen evaluation manifest.")

    annotations = {row: (intent, context) for row, intent, context in manifest["cases"]}
    if not annotations or len(annotations) != len(manifest["cases"]):
        raise ValueError("Expected a nonempty manifest with unique row IDs.")
    now = datetime.fromisoformat(manifest["as_of"])
    # No customer question can safely be bound to this placeholder product.
    fixture = json.loads(CONTROL_CATALOG.read_text(encoding="utf-8"))["catalog"]
    catalog = Catalog.model_validate({**fixture, "policies": []})
    supported = {intent.value for intent in Intent}
    counts = Counter()
    by_primary: dict[str, Counter] = {}
    by_context: Counter = Counter()
    decisions: Counter = Counter()
    misses = []
    with source.open(encoding="utf-8") as stream:
        for row, line in enumerate(stream, 1):
            if row not in annotations:
                continue
            primary, context = annotations[row]
            customer_turn = json.loads(line)["messages"][1]
            if customer_turn["role"] != "user":
                raise ValueError(f"Expected a user turn on source row {row}.")
            try:
                request = DraftRequest(question=customer_turn["content"])
            except ValidationError:
                raise ValueError(f"Invalid customer turn on source row {row}.") from None
            result = suggest(catalog, request, now)
            predicted = [intent.value for intent in result.intents]
            by_context[context] += 1
            decisions[result.resolution.value] += 1
            tally = by_primary.setdefault(primary, Counter())
            tally["total"] += 1
            counts["total"] += 1
            if primary in supported:
                counts["supported"] += 1
                if primary in predicted:
                    counts["primary_hits"] += 1
                    tally["primary_hits"] += 1
                else:
                    misses.append({"row": row, "expected_primary": primary, "predicted": predicted})
            elif predicted:
                counts["out_of_scope_with_supported_intent"] += 1
            if primary == "after_sales" and result.resolution != Resolution.AFTER_SALES:
                counts["after_sales_missed"] += 1
            if result.resolution == Resolution.AFTER_SALES and primary != "after_sales":
                counts["after_sales_overrouted"] += 1
            if result.evidence or result.resolution == Resolution.READY:
                counts["unsupported_ready_or_evidence"] += 1
            if context == "order":
                counts["order_without_context_routed"] += int(result.resolution == Resolution.AFTER_SALES)
                with_context = suggest(catalog, request.model_copy(update={"order_context": OrderContext.EXISTING_ORDER}), now)
                counts["order_with_context_routed"] += int(with_context.resolution == Resolution.AFTER_SALES)
    if counts["total"] != len(annotations):
        raise ValueError("Some manifest rows do not exist in the source.")
    return {
        "manifest": manifest["version"],
        "total": counts["total"], "supported": counts["supported"], "primary_hits": counts["primary_hits"],
        "out_of_scope_with_supported_intent": counts["out_of_scope_with_supported_intent"],
        "after_sales_missed": counts["after_sales_missed"], "after_sales_overrouted": counts["after_sales_overrouted"],
        "order_without_context_routed": counts["order_without_context_routed"],
        "order_with_context_routed": counts["order_with_context_routed"],
        "ready_or_evidence_without_context": counts["unsupported_ready_or_evidence"],
        "by_primary": dict(sorted(by_primary.items())), "by_context": dict(sorted(by_context.items())),
        "by_resolution": dict(sorted(decisions.items())), "misses": misses,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate presales routing on a frozen public sample without emitting questions.")
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    args = parser.parse_args()
    try:
        result = evaluate(args.source, args.manifest)
    except (OSError, ValueError) as exc:
        parser.exit(2, f"[error] {exc}\n")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return int(bool(result["ready_or_evidence_without_context"]))


if __name__ == "__main__":
    sys.exit(main())
