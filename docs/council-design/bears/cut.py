# Makes shared/art/council/ from the pose sheet: cuts each pose out, keys out
# the magenta, recolours the green fur per lab and puts the lab's logo on the
# badge. Then copies the iPhone's and Android's own copies.
#   uv run --with pillow --with numpy python cut.py
import pathlib, shutil
import numpy as np
from PIL import Image
HERE = pathlib.Path(__file__).parent
ROOT = HERE.parents[2]
OUT = ROOT / 'shared/art/council'
COPIES = [ROOT / 'ios/Threadbear/Council', ROOT / 'android-native/app/src/main/assets/council']
# Each pose's badge centre in the sheet. The eighth, cheering, isn't used.
POSES = {'writing': (224, 130), 'sitting': (668, 130), 'talking': (1109, 130), 'holding': (1555, 130),
         'measuring': (224, 574), 'judging': (668, 574), 'asleep': (1109, 597)}
# Fur, and muzzle and ears. No entry for a lab: `plain`, Threadbear's green.
LABS = {'codex': ((236, 238, 240), (255, 255, 255)), 'grok': ((92, 97, 108), (176, 182, 192)),
        'claude': ((205, 112, 76), (250, 214, 190)), 'gemini': ((78, 130, 238), (200, 219, 255)),
        'opencode': ((214, 168, 92), (250, 232, 196)), 'plain': None}
W, H, LOGO = 240, 236, 60
a = np.asarray(Image.open(HERE / 'sheet.png').convert('RGB')).astype(float) / 255
r, g, b = a[..., 0], a[..., 1], a[..., 2]
mag = np.clip(np.minimum(r, b) - g, 0, 1)
alpha = np.clip(1 - mag * 1.02, 0, 1); alpha[alpha < .06] = 0; alpha[mag < .12] = 1
fg = np.where(alpha[..., None] > 0, (a - (1 - alpha[..., None]) * np.array([1, 0, 1])) / np.maximum(alpha[..., None], .06), 0).clip(0, 1)
r, g, b = fg[..., 0], fg[..., 1], fg[..., 2]
green = np.clip((g - np.maximum(r, b)) / .12, 0, 1)[..., None]
mint = np.clip((np.minimum(r, b) / np.maximum(g, .01) - .22) / .4, 0, 1)[..., None]
OUT.mkdir(parents=True, exist_ok=True)
for lab, fur in LABS.items():
    out = fg
    if fur:
        dark, light = (np.array(c) / 255 for c in fur)
        col = dark * (g / .79)[..., None] * (1 - mint) + light * g[..., None] * mint
        out = fg * (1 - green) + col.clip(0, 1) * green
    sheet = Image.fromarray((np.dstack([out, alpha]).clip(0, 1) * 255).astype('uint8'), 'RGBA')
    logo = HERE / 'logos' / f'{lab}.png'
    for pose, (cx, cy) in POSES.items():
        y0 = (574 if pose == 'asleep' else cy) - 130
        cell = sheet.crop((cx - 222, y0, cx + 222, y0 + 436))
        if y0 == 0 and pose != 'writing':  # the row below's tufts
            cell.paste((0, 0, 0, 0), (0, 428, 444, 436))
        if logo.exists():
            mark = Image.open(logo).convert('RGBA').resize((LOGO, LOGO), Image.LANCZOS)
            cell.alpha_composite(mark, (222 - LOGO // 2, cy - y0 - LOGO // 2))
        # Every bear's feet on the picture's bottom edge, as the apps stand them on the box.
        feet = np.where((np.asarray(cell)[..., 3] > 128).any(1))[0].max() + 1
        stood = Image.new('RGBA', cell.size)
        stood.paste(cell, (0, cell.height - int(feet)))
        stood.resize((W, H), Image.LANCZOS).save(OUT / f'council_{lab}_{pose}.webp', quality=84, method=6)
for copy in COPIES:
    copy.mkdir(parents=True, exist_ok=True)
    for f in OUT.glob('*.webp'): shutil.copy(f, copy)
