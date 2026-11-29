"""Print the problems that should open a thread for a completed gallery."""

from contextlib import suppress
import json
import os
from pathlib import Path
import sys


QUOTA = "no Claude login with room in the small-model pool"


def compared_successfully(result):
    if "compared" in result:
        return result["compared"] is True
    if not result.get("looked"):
        return False
    # Older galleries only recorded whether looks.json existed. A row
    # also needs both pictures and an answer without an error.
    for row in result.get("results", []):
        if row.get("lookError"):
            continue
        surfaces = row.get("surfaces", {})
        mac = "Mac (GPUI), another runner"
        if surfaces.get(mac, {}).get("file") and any(
            label != mac and shot.get("file") for label, shot in surfaces.items()
        ):
            return True
    return False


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
        if compared_successfully(result):
            return False
    return False


def main(gallery):
    result = json.loads((gallery / "results.json").read_text())
    errors = result.get("lookErrors", [])
    state = gallery.parent / ".visual-quota"
    try:
        saved = state.read_text().strip()
    except (OSError, UnicodeError):
        saved = None
    reported = saved == "reported" if saved in ("reported", "clear") else previous_quota(gallery)
    blocked = QUOTA in errors
    current = "reported" if blocked or (reported and not compared_successfully(result)) else "clear"
    if current != saved:
        temporary = state.with_name(f"{state.name}.{os.getpid()}")
        try:
            temporary.write_text(current + "\n")
            temporary.replace(state)
        except OSError:
            # A quota marker is optional. Always report the gallery's problems.
            with suppress(OSError):
                temporary.unlink()

    for failure in result["failures"] + result.get("differences", []):
        print(failure)
    if blocked and reported:
        errors = [error for error in errors if error != QUOTA]
    if errors:
        print("The looks check could not compare some scenarios: " + "; ".join(errors))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
