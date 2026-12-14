"""WAF stage-2 image-selection challenge tiles (pure rendering, no DB)."""
import io
import random
from collections import Counter

import pytest
from PIL import Image

from services import waf_challenge_images as mod

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


def test_categories_and_labels():
    assert len(mod.CATEGORIES) >= 8
    assert len(set(mod.CATEGORIES)) == len(mod.CATEGORIES)
    for cat in mod.CATEGORIES:
        label = mod.CATEGORY_LABELS[cat]
        assert label["fa"].strip()
        assert label["en"].strip()


@pytest.mark.parametrize("category", mod.CATEGORIES)
def test_every_category_renders_valid_png(category):
    png = mod.render_tile(category, random.Random(42))
    assert png.startswith(PNG_MAGIC)
    assert len(png) > 2048  # non-trivial artwork, not a blank fill
    img = Image.open(io.BytesIO(png))
    img.load()
    assert img.size == (240, 240)
    # Not blank: many distinct colours.
    assert len(img.convert("RGB").getcolors(maxcolors=100000)) > 20


def test_unknown_category_rejected():
    with pytest.raises(ValueError):
        mod.render_tile("spaceship", random.Random(1))


def test_same_category_varies_with_seed():
    renders = {mod.render_tile("car", random.Random(seed)) for seed in range(6)}
    assert len(renders) == 6  # position/colour/background all vary


def test_deterministic_with_seeded_rng():
    a = mod.render_tile("cat", random.Random(1234))
    b = mod.render_tile("cat", random.Random(1234))
    assert a == b


def test_grid_shape_and_answers():
    for seed in range(40):
        grid = mod.generate_grid(random.Random(seed))
        assert grid["target"] in mod.CATEGORIES
        assert len(grid["tiles"]) == 9
        cats = [t["category"] for t in grid["tiles"]]
        assert all(c in mod.CATEGORIES for c in cats)
        expected = sorted(i for i, c in enumerate(cats) if c == grid["target"])
        assert grid["answers"] == expected
        assert 3 <= len(grid["answers"]) <= 4
        # Distractors: never the target, no category more than 3 times.
        distractors = Counter(c for c in cats if c != grid["target"])
        assert all(n <= 3 for n in distractors.values())
        for tile in grid["tiles"]:
            assert tile["png"].startswith(PNG_MAGIC)


def test_grid_tiles_are_distinct_images():
    grid = mod.generate_grid(random.Random(7))
    assert len({t["png"] for t in grid["tiles"]}) == 9
