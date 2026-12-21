"""Regression checks for the DDS loader racing the last named reference."""
from pathlib import Path
import unittest


class TextureLifetimeTest(unittest.TestCase):
    def test_cache_lock_covers_lookup_and_retirement(self):
        folder = Path(__file__).resolve().parents[2] / "src/engine/client/library/clientGraphics/src/shared"
        source = (folder / "TextureList.cpp").read_text(encoding="latin1")

        def body(signature):
            return source.split(signature, 1)[1].split("\n}", 1)[0]

        lookup = body("Texture const * TextureList::create(")
        self.assertLess(lookup.index("TextureLock lock;"), lookup.index("ms_namedTextures->find"))
        self.assertLess(lookup.index("ms_namedTextures->find"), lookup.index("++texture->m_referenceCount"))
        fetch = body("void Texture::fetch() const")
        self.assertLess(fetch.index("TextureLock lock;"), fetch.index("++m_referenceCount"))
        release = body("void Texture::release() const")
        self.assertLess(release.index("TextureLock lock;"), release.index("--m_referenceCount"))
        self.assertLess(release.index("--m_referenceCount"), release.index("removeFromList(this)"))
        unlock = release.index("\n\t}")
        self.assertLess(release.index("removeFromList(this)"), unlock)
        self.assertLess(unlock, release.index("delete const_cast"))
        self.assertIn("it->second == texture", body("void TextureList::removeFromList("))

    def test_last_release_against_loader(self):
        # Model only the last reference and a non-creating cache lookup.
        # Lookup and increment are one locked operation in both versions.
        def simulate(events):
            refs, cached, retire, borrowed = 1, True, False, False
            for event in events:
                if event == "lookup" and cached:
                    refs += 1
                    borrowed = True
                elif event == "drop":
                    refs -= 1
                    retire = refs == 0
                elif event == "erase" and retire:
                    cached = False
                elif event == "delete" and retire:
                    return not borrowed and refs == 0 and not cached
            return borrowed and refs == 1 and cached

        # The old gap allows a new borrower after the decision to delete.
        self.assertFalse(simulate(["drop", "lookup", "erase", "delete"]))
        # In the fixed code only deletion happens outside the lock.
        for position in (0, 2, 3):
            events = ["drop", "erase", "delete"]
            events.insert(position, "lookup")
            self.assertTrue(simulate(events), events)
