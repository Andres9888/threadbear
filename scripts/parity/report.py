"""Print the problems that should open a thread for a completed gallery."""

import json
from pathlib import Path
import sys


QUOTA = "no Claude login with room in the small-model pool"


def quota_already_reported(gallery):
    for previous in sorted(gallery.parent.glob("20*"), reverse=True):
        if previous.name >= gallery.name or not (previous / ".reported").is_file():
            continue
        try:
            result = json.loads((previous / "results.json").read_text())
        except (OSError, ValueError):
            continue
        errors = result.get("lookErrors", [])
        if QUOTA in errors:
            return True
        if result.get("looked") and not errors:
            return False
    return False


def main(gallery):
    result = json.loads((gallery / "results.json").read_text())
    for failure in result["failures"] + result.get("differences", []):
        print(failure)
    errors = result.get("lookErrors", [])
    if QUOTA in errors and quota_already_reported(gallery):
        errors = [error for error in errors if error != QUOTA]
    if errors:
        print("The looks check could not compare some scenarios: " + "; ".join(errors))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
