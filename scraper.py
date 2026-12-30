import logging
import re
import time
from datetime import datetime, timezone
from urllib import robotparser
from urllib.parse import urljoin, urlparse

import requests
from bs4 import BeautifulSoup
from sqlalchemy import insert, select

from db import engine, init_db, listings

SOURCE = "binalar"
BASE = "https://binalar.az/"
UA = "Mozilla/5.0 (compatible; ListingsPanel/1.0; personal-analysis)"
MAX_PAGES = 5  # ən çox neçə səhifəyə baxılsın (yeni elanlar başdadır)
DELAY = 3  # səhifələr arası gözləmə, saniyə

LISTING_RE = re.compile(r"/([^/]+)-(\d{4,})/?$")  # /2-otaqli-menzil-...-732164
PRICE_RE = re.compile(r"\d\s*(?:₼|AZN)")
CITY_RE = re.compile(r"(Bakı|Abşeron|Xırdalan|Sumqayıt|Gəncə|Naxçıvan MR) / ([^/]{2,30}?) /")

log = logging.getLogger("scraper")


def robots_ok():
    rp = robotparser.RobotFileParser(urljoin(BASE, "/robots.txt"))
    try:
        rp.read()
    except Exception:
        log.warning("robots.txt oxunmadı, davam edilir")
        return True
    return rp.can_fetch(UA, BASE)


def find_card(a):
    """Linkin ətrafındakı elan kartını tapır (qiymət də həmin kartdadır)."""
    node = a
    for _ in range(6):
        node = node.parent
        if node is None:
            break
        ids = {m.group(2) for x in node.find_all("a", href=True)
               if (m := LISTING_RE.search(urlparse(x["href"]).path))}
        if len(ids) > 1:  # artıq bütün siyahıya çatdıq, kart tapılmadı
            break
        if PRICE_RE.search(node.get_text(" ")):
            return node
    return a.parent or a


def parse_card(url, text):
    slug = urlparse(url).path.strip("/")
    pm = re.search(r"(\d[\d\s]*\d|\d)\s*(₼|AZN)(?:\s*/\s*(ay|gün))?", text)
    am = re.search(r"(\d+(?:[.,]\d+)?)\s*(?:m²|m2)", text)
    rm = re.search(r"(\d+)-otaqli", slug)
    cm = CITY_RE.search(text)
    return {
        "url": url,
        "title": slug,
        "deal": "rent" if "kiraye" in slug else "sale" if "satilir" in slug else None,
        "price": float(re.sub(r"\D", "", pm.group(1))) if pm else None,
        "currency": "AZN" if pm else None,
        "period": pm.group(3) if pm else None,
        "rooms": int(rm.group(1)) if rm else None,
        "area_m2": float(am.group(1).replace(",", ".")) if am else None,
        "location": f"{cm.group(1)} / {cm.group(2)}" if cm else None,
        "card_text": text[:1500],
    }


def parse_page(html):
    soup = BeautifulSoup(html, "html.parser")
    found = {}
    for a in soup.find_all("a", href=True):
        p = urlparse(a["href"])
        m = LISTING_RE.search(p.path)
        if not m or p.netloc not in ("", "binalar.az", "www.binalar.az") or m.group(2) in found:
            continue
        row = parse_card(urljoin(BASE, a["href"]), find_card(a).get_text(" ", strip=True))
        found[m.group(2)] = {**row, "source": SOURCE, "external_id": m.group(2)}
    return found


def next_url(html):
    a = BeautifulSoup(html, "html.parser").find("a", href=re.compile("cursor_direction=next"))
    return urljoin(BASE, a["href"]) if a else None


def scrape():
    init_db()
    if not robots_ok():
        log.error("robots.txt bu səhifəyə icazə vermir, dayandırıldı")
        return 0

    with engine.connect() as conn:
        known = set(conn.execute(
            select(listings.c.external_id).where(listings.c.source == SOURCE)).scalars())

    new, url = [], BASE
    for page in range(1, MAX_PAGES + 1):
        try:
            r = requests.get(url, headers={"User-Agent": UA}, timeout=20)
            r.raise_for_status()
        except requests.RequestException as e:
            log.error("Səhifə alınmadı %s: %s", url, e)
            break

        found = parse_page(r.text)
        if not found:
            log.warning("Səhifədə elan tapılmadı. Səhifə JS ilə yüklənir ola bilər.")
        fresh = [row for ext, row in found.items() if ext not in known]
        known.update(row["external_id"] for row in fresh)
        new += fresh
        log.info("Səhifə %d: %d elan, %d yeni", page, len(found), len(fresh))

        nxt = next_url(r.text)
        if not fresh or not nxt:  # sıralama yenidən köhnəyə gedir, yeni yoxdursa dayan
            break
        url = nxt
        time.sleep(DELAY)

    if new:
        now = datetime.now(timezone.utc)
        with engine.begin() as conn:
            conn.execute(insert(listings), [{**row, "first_seen": now} for row in new])
    log.info("Cəmi yeni elan: %d", len(new))
    return len(new)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    scrape()
