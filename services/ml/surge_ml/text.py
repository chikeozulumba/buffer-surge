"""Small text helpers shared by features, offline topics and the hash embedder."""

import re
import unicodedata
from collections import Counter

HASHTAG = re.compile(r"(?<!\w)#(\w{2,})", re.UNICODE)
MENTION = re.compile(r"(?<!\w)@(\w{2,})", re.UNICODE)
URL = re.compile(r"https?://\S+", re.IGNORECASE)
WORD = re.compile(r"[^\W\d_][\w'’-]*", re.UNICODE)

STOPWORDS = frozenset(
    """a about above after again against all am an and any are as at be because been before being
    below between both but by can could did do does doing down during each few for from further had
    has have having he her here hers herself him himself his how i if in into is it its itself just
    me more most my myself no nor not now of off on once only or other our ours ourselves out over
    own same she should so some such than that the their theirs them themselves then there these
    they this those through to too under until up very was we were what when where which while who
    whom why will with you your yours yourself yourselves new get got make made today tomorrow
    week day check link bio our us via let lets one two also like just really""".split()
)


def normalize(text: str) -> str:
    return unicodedata.normalize("NFKC", text).lower()


def words(text: str) -> list[str]:
    return [w.strip("'’-") for w in WORD.findall(normalize(URL.sub(" ", text)))]


def hashtags(text: str) -> list[str]:
    return [h.lower() for h in HASHTAG.findall(text)]


def mentions(text: str) -> list[str]:
    return [m.lower() for m in MENTION.findall(text)]


def urls(text: str) -> list[str]:
    return URL.findall(text)


def emoji_count(text: str) -> int:
    return sum(1 for ch in text if unicodedata.category(ch) == "So")


def keywords(text: str, limit: int = 3) -> list[str]:
    """Most frequent content words (no stopwords, hashtags or mentions), ties by first use."""
    tagged = set(hashtags(text)) | set(mentions(text))
    candidates = [
        w
        for w in words(HASHTAG.sub(" ", MENTION.sub(" ", text)))
        if len(w) >= 4 and w not in STOPWORDS and w not in tagged
    ]
    counts = Counter(candidates)
    order = {w: i for i, w in reversed(list(enumerate(candidates)))}
    return sorted(counts, key=lambda w: (-counts[w], order[w]))[:limit]
