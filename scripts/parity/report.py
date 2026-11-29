"""Print the problems that should open a thread for a completed gallery."""

import json
import os
from pathlib import Path
import sys


QUOTA = "no Claude login with room in the small-model pool"


def previous_quota(gallery):
    # Carry over the most recent report from before the marker existed.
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
        if result.get("compared") or ("compared" not in result and result.get("looked") and not errors):
            return False
    return False


def main(gallery):
    result = json.loads((gallery / "results.json").read_text())
    errors = result.get("lookErrors", [])
    state = gallery.parent / ".visual-quota"
    try:
        saved = state.read_text().strip()
    except FileNotFoundError:
        saved = None
    reported = saved == "reported" if saved is not None else previous_quota(gallery)
    blocked = QUOTA in errors
    current = "reported" if blocked or (reported and not result.get("compared")) else "clear"
    if current != saved:
        temporary = state.with_name(f"{state.name}.{os.getpid()}")
        temporary.write_text(current + "\n")
        temporary.replace(state)

    for failure in result["failures"] + result.get("differences", []):
        print(failure)
    if blocked and reported:
        errors = [error for error in errors if error != QUOTA]
    if errors:
        print("The looks check could not compare some scenarios: " + "; ".join(errors))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
