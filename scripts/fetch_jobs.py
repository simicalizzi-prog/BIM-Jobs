"""Raccoglie offerte BIM 100% remote dalle API pubbliche, le filtra, le geolocalizza,
scrive data/jobs.json e invia una notifica push per ogni nuova offerta sopra soglia.
Eseguito da .github/workflows/fetch.yml. Variabili d'ambiente (secret GitHub):
  ADZUNA_APP_ID, ADZUNA_APP_KEY        facoltative (fonte Adzuna)
  CV_KEYWORDS                          chiavi competenze del CV, copiate dall'app
  PUSH_SUBSCRIPTION, VAPID_PRIVATE_KEY facoltative (notifiche)
  MATCH_MIN                            soglia notifiche, default 60
"""
import html, json, os, re, sys, time
from datetime import datetime, timezone
from pathlib import Path
import requests

ROOT = Path(__file__).resolve().parent.parent
SK = json.loads((ROOT / "skills.json").read_text(encoding="utf-8"))
SRC = json.loads((ROOT / "sources.json").read_text(encoding="utf-8"))
OUT = ROOT / "data" / "jobs.json"
GEO = ROOT / "data" / "geocache.json"
UA = {"User-Agent": "bim-remote-jobs/0.1 (personal job alert; github pages)"}

for s in SK["skills"]:
    s["rx"] = re.compile(s["re"], re.I)
ROLES = re.compile(SK["roles"], re.I)
BIM = re.compile(SK["bimFilter"], re.I)

# ---------- utilità ----------
def clean(t, n=1500):
    t = html.unescape(re.sub(r"<[^>]+>", " ", t or ""))
    return re.sub(r"\s+", " ", t).strip()[:n]

def iso(v):
    if v in (None, ""):
        return None
    if isinstance(v, (int, float)):
        return datetime.fromtimestamp(v, timezone.utc).isoformat()
    for f in ("%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%a, %d %b %Y %H:%M:%S %z", "%Y-%m-%d"):
        try:
            d = datetime.strptime(str(v).replace("Z", "+0000"), f)
            return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).isoformat()
        except ValueError:
            pass
    return None

def get(url, **kw):
    r = requests.get(url, headers=UA, timeout=30, **kw)
    r.raise_for_status()
    return r

# ---------- idoneità "remoto da Italia" ----------
OK_LOC = re.compile(r"anywhere|worldwide|global|europe|\beu\b|emea|ital|cet|utc\+?[01]\b|gmt\+?[01]\b", re.I)
BAD_LOC = re.compile(r"\b(us|usa|u\.s\.)\b|united states|canada|latam|latin america|americas|north america|australia|india|philippines|asia|apac|brazil|mexico", re.I)
IT_LOC = re.compile(r"ital|milan|roma|rome|torino|turin|bologna|napoli|firenze|brescia|verona|padova|genova", re.I)
EU_LOC = re.compile(r"europe|\beu\b|emea|spain|españa|germany|france|netherlands|portugal|ireland|united kingdom|\buk\b|poland|switzerland|austria|belgium|sweden|denmark|norway|finland|czech|greece|romania", re.I)

def eligible(loc):
    loc = loc or ""
    if not loc.strip() or OK_LOC.search(loc) or IT_LOC.search(loc) or EU_LOC.search(loc):
        return True
    return False                                   # solo offerte aperte a Italia/Europa/mondo

def region(loc, country=None):
    if country == "IT" or IT_LOC.search(loc or ""):
        return "IT"
    if EU_LOC.search(loc or "") or country in ("ES", "DE", "FR", "NL", "GB", "PT", "IE", "BE", "AT", "CH", "PL"):
        return "EU"
    return "WORLD"

def is_bim(title, desc):
    return bool(BIM.search(title) or ROLES.search(title) or re.search(r"modell?eur|modelador|modellatore", title, re.I))   # ruolo BIM nel titolo

COUNTRIES = [("IT", r"ital|milan|roma\b|rome\b|torino|turin|bologna|napoli|firenze|brescia|verona|padova|genova"),
             ("NL", r"netherlands|nederland|holland|amsterdam|rotterdam"), ("DE", r"germany|deutschland|berlin|m[uü]nchen|hamburg"),
             ("GB", r"united kingdom|\buk\b|england|scotland|wales|london"), ("ES", r"spain|espa[nñ]a|madrid|barcelona"),
             ("FR", r"france|paris|lyon"), ("PL", r"poland|polska|warszawa|krak[oó]w"), ("PT", r"portugal|lisbo"),
             ("IE", r"ireland|dublin"), ("BE", r"belgi|bruxelles|brussel"), ("AT", r"austria|[öo]sterreich|wien|vienna"),
             ("CH", r"switzerland|schweiz|suisse|z[uü]rich"), ("SE", r"sweden|sverige|stockholm"), ("DK", r"denmark|danmark"),
             ("NO", r"norway|norge"), ("FI", r"finland|suomi"), ("CZ", r"czech|praha|prague"), ("RO", r"romania"), ("GR", r"greece")]

def country_of(loc):
    for code, rx in COUNTRIES:
        if re.search(rx, loc or "", re.I):
            return code
    return None

def job(source, jid, title, company, url, loc, desc, pub, lat=None, lon=None, country=None):
    return {"id": f"{source}:{jid}", "source": source, "title": clean(title, 200), "company": clean(company, 120),
            "url": url, "location": clean(loc, 120) or "Remoto", "description": clean(desc),
            "published": iso(pub), "lat": lat, "lon": lon, "region": region(loc, country),
            "country": country or country_of(loc)}

# ---------- fonti ----------
def src_himalayas():
    out = []
    for q in ("BIM", "Revit"):
        for j in get("https://himalayas.app/jobs/api/search", params={"q": q, "sort": "recent"}).json().get("jobs", []):
            loc = ", ".join(j.get("locationRestrictions") or []) or "Worldwide"
            out.append(job("himalayas", j.get("guid") or j.get("applicationLink"), j.get("title"), j.get("companyName"),
                           j.get("applicationLink") or j.get("guid"), loc, j.get("description") or j.get("excerpt"), j.get("pubDate")))
        time.sleep(1)
    return out

def src_jobicy():
    out = []
    for tag in ("bim", "revit"):
        for j in get("https://jobicy.com/api/v2/remote-jobs", params={"count": 50, "tag": tag}).json().get("jobs", []):
            out.append(job("jobicy", j.get("id"), j.get("jobTitle"), j.get("companyName"), j.get("url"),
                           j.get("jobGeo"), j.get("jobDescription") or j.get("jobExcerpt"), j.get("pubDate")))
    return out

def src_remotive():
    if datetime.now(timezone.utc).hour % 6:          # Remotive chiede max ~4 chiamate/giorno
        return None
    return [job("remotive", j["id"], j.get("title"), j.get("company_name"), j.get("url"),
                j.get("candidate_required_location"), j.get("description"), j.get("publication_date"))
            for j in get("https://remotive.com/api/remote-jobs").json().get("jobs", [])]

def src_remoteok():
    data = get("https://remoteok.com/api").json()
    return [job("remoteok", j.get("id"), j.get("position"), j.get("company"), j.get("url"),
                j.get("location"), j.get("description"), j.get("date"))
            for j in data if isinstance(j, dict) and j.get("position")]

def src_arbeitnow():
    return [job("arbeitnow", j.get("slug"), j.get("title"), j.get("company_name"), j.get("url"),
                j.get("location"), j.get("description"), j.get("created_at"))
            for j in get("https://www.arbeitnow.com/api/job-board-api").json().get("data", []) if j.get("remote")]

def src_weworkremotely():
    import xml.etree.ElementTree as ET
    root = ET.fromstring(get("https://weworkremotely.com/remote-jobs.rss").content)
    out = []
    for it in root.iter("item"):
        t = it.findtext("title") or ""
        company, _, title = t.partition(": ")
        out.append(job("weworkremotely", it.findtext("guid") or it.findtext("link"), title or t, company,
                       it.findtext("link"), it.findtext("region"), it.findtext("description"), it.findtext("pubDate")))
    return out

# Adzuna non ha un filtro "remoto": la ricerca full-text (annuncio completo) richiede BIM/Revit + un termine remoto nella lingua del Paese
ADZ_REMOTE = {"it": "remoto smartworking telelavoro remote", "es": "remoto teletrabajo remote", "gb": "remote homeworking",
              "de": "remote homeoffice", "fr": "teletravail remote", "nl": "remote thuiswerken", "at": "remote homeoffice",
              "be": "remote teletravail", "ch": "remote homeoffice", "pl": "zdalna remote"}

def src_adzuna():
    aid, key = os.getenv("ADZUNA_APP_ID"), os.getenv("ADZUNA_APP_KEY")
    if not (aid and key):
        return None
    out = []
    for c, rem in ADZ_REMOTE.items():
        for kw in ("bim", "revit"):
            try:
                res = get(f"https://api.adzuna.com/v1/api/jobs/{c}/search/1",
                          params={"app_id": aid, "app_key": key, "results_per_page": 50, "what": kw, "what_or": rem,
                                  "max_days_old": 30, "sort_by": "date", "content-type": "application/json"}).json().get("results", [])
            except Exception as e:
                print(f"  adzuna {c}/{kw}: {e}", file=sys.stderr); continue
            for j in res:
                out.append(job("adzuna", j.get("id"), j.get("title"), (j.get("company") or {}).get("display_name"),
                               j.get("redirect_url"), (j.get("location") or {}).get("display_name"), j.get("description"),
                               j.get("created"), j.get("latitude"), j.get("longitude"), c.upper()))
            time.sleep(1)
    return out

FETCHERS = {"himalayas": src_himalayas, "jobicy": src_jobicy, "remotive": src_remotive, "remoteok": src_remoteok,
            "arbeitnow": src_arbeitnow, "weworkremotely": src_weworkremotely, "adzuna": src_adzuna}

def trusted(s):
    if not s.get("enabled"):
        return False
    tp = s.get("trustpilot")
    return SRC.get("includeUnverified", True) if tp is None else tp >= SRC.get("minTrustpilot", 0)

# ---------- geocoding (Nominatim, con cache) ----------
def geocode(jobs):
    cache = json.loads(GEO.read_text()) if GEO.exists() else {}
    skip = re.compile(r"^(remote|remoto|worldwide|anywhere|global|europe|emea|eu)\b", re.I)
    n = 0
    for j in jobs:
        if j["lat"] is not None:
            continue
        loc = j["location"].split("|")[0].split(";")[0].strip()
        if not loc or skip.match(loc):
            continue
        if loc not in cache and n < 40:
            try:
                r = get("https://nominatim.openstreetmap.org/search", params={"q": loc, "format": "json", "limit": 1}).json()
                cache[loc] = [float(r[0]["lat"]), float(r[0]["lon"])] if r else None
            except Exception:
                cache[loc] = None
            n += 1; time.sleep(1.1)
        if cache.get(loc):
            j["lat"], j["lon"] = cache[loc]
    GEO.write_text(json.dumps(cache, ensure_ascii=False, indent=0))

# ---------- match (stessa formula di app.js → score) ----------
def score(j, cv):
    if not cv:
        return None
    text = f"{j['title']} {j['description']}"
    js = [s for s in SK["skills"] if s["rx"].search(text)]
    wj = sum(s["w"] for s in js); wm = sum(s["w"] for s in js if s["k"] in cv)
    role = 1 if ROLES.search(j["title"]) else (0.5 if BIM.search(text) else 0)
    cov = (wm / wj if wj else 0) * min(1, wj / 6)          # annunci poveri di dettagli pesano meno
    return round(100 * (0.7 * cov + 0.3 * role))

def push(new):
    sub, priv = os.getenv("PUSH_SUBSCRIPTION"), os.getenv("VAPID_PRIVATE_KEY")
    cv = {k.strip() for k in (os.getenv("CV_KEYWORDS") or "").split(",") if k.strip()}
    if not (sub and priv and cv and new):
        return
    from pywebpush import webpush, WebPushException
    th = int(os.getenv("MATCH_MIN") or 60)
    hits = sorted(((score(j, cv), j) for j in new), key=lambda x: -x[0])
    hits = [(s, j) for s, j in hits if s >= th][:5]
    for s, j in hits:
        try:
            webpush(json.loads(sub), json.dumps({"title": f"{s}% · {j['title']}", "body": f"{j['company']} · {j['location']}", "url": j["url"]}),
                    vapid_private_key=priv, vapid_claims={"sub": os.getenv("VAPID_SUBJECT") or "mailto:noreply@example.com"})
        except WebPushException as e:
            print(f"  push: {e}", file=sys.stderr)
    print(f"push inviate: {len(hits)}")

def main():
    old = json.loads(OUT.read_text()) if OUT.exists() else {"jobs": []}
    old_ids = {j["id"] for j in old.get("jobs", [])} if not old.get("demo") else set()
    jobs, kept = [], {}
    for s in SRC["sources"]:
        f = FETCHERS.get(s["id"])
        if not f or not trusted(s):
            continue
        try:
            got = f()
        except Exception as e:
            print(f"{s['id']}: errore {e}", file=sys.stderr); got = None
        if got is None:                                   # fonte saltata: mantiene le offerte precedenti
            jobs += [j for j in old.get("jobs", []) if j["source"] == s["id"] and not old.get("demo")]; continue
        ok = [j for j in got if j["url"] and is_bim(j["title"], j["description"]) and (j["region"] != "WORLD" or eligible(j["location"]))]
        print(f"{s['id']}: {len(got)} lette, {len(ok)} BIM remote idonee")
        jobs += ok
    for j in jobs:                                        # deduplica per titolo+azienda
        kept.setdefault((j["title"].lower(), j["company"].lower()), j)
    jobs = list(kept.values())
    geocode(jobs)
    jobs.sort(key=lambda j: j["published"] or "", reverse=True)
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps({"updated": datetime.now(timezone.utc).isoformat(), "jobs": jobs}, ensure_ascii=False, indent=1))
    new = [j for j in jobs if j["id"] not in old_ids]
    print(f"totale {len(jobs)}, nuove {len(new)}")
    push(new)

if __name__ == "__main__":
    main()
