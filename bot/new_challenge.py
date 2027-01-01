import argparse
import os
import re
import sys
import time
from typing import Any
from dotenv import load_dotenv
from pymongo import MongoClient
import requests

# Load environment variables
load_dotenv()

MONGO_URI = os.getenv("MONGO_URI")
if not MONGO_URI:
    print("[!] Error: MONGO_URI is not set in environment or .env file.", file=sys.stderr)
    sys.exit(1)

API_URL = "https://graphql.anilist.co"

HEADERS = {
    "Content-Type": "application/json",
    "Accept": "application/json",
    "User-Agent": "AWC-Tracker/1.0",
}

# AniList Masterlist Activity IDs
ANIME_MASTERLIST_ID = 26266744
MANGA_MASTERLIST_ID = 29647185
GACHA_FORUM_ID = "67067"

# GraphQL Queries
QUERY_ACTIVITY_BY_ID = """
query ($id: Int) {
  Activity (id: $id) {
    ... on TextActivity {
      id
      text
    }
    ... on MessageActivity {
      id
      message
    }
  }
}
"""

QUERY_THREAD = """
query ($id: Int) {
  Thread (id: $id) {
    id
    title
    body
  }
}
"""

# Matches all image types used on AniList in document order
IMAGE_REGEX = re.compile(
    r'img\s*\d*%?\s*\(\s*(https?://[^\)\s]+)\s*\)'
    r'|!\[.*?\]\(\s*(https?://[^\)\s]+)\s*\)'
    r'|<img\b[^>]*?\bsrc=["\']?(https?://[^\s"\'>]+)["\']?'
    r'|\[img\]\s*(https?://[^\[\s]+)\s*\[/img\]'
    r'|(https?://[^\s"\'<>\)]+?\.(?:png|jpe?g|gif|webp|svg)(?:\?[^\s"\'<>\)]*)?)',
    re.IGNORECASE,
)

MONTHS = [
    "january", "february", "march", "april", "may", "june",
    "july", "august", "september", "october", "november", "december",
]

SEASONS = ["winter", "spring", "summer", "fall", "autumn"]


def get_mongo_db(client: MongoClient):
    """Retrieves the default database from the URI or falls back to 'awc'."""
    db_name = os.getenv("MONGO_DB_NAME")
    if db_name:
        return client[db_name]
    try:
        return client.get_default_database()
    except Exception:
        return client["awc"]


def send_graphql_request(
    session: requests.Session, query: str, variables: dict[str, Any]
) -> dict[str, Any]:
    """Sends a GraphQL request with automatic retry handling for rate limits (HTTP 429)."""
    while True:
        try:
            response = session.post(
                API_URL,
                json={"query": query, "variables": variables},
                headers=HEADERS,
                timeout=20,
            )
            if response.status_code == 429:
                retry_after = int(response.headers.get("Retry-After", 5))
                print(f"  [!] Rate limited. Waiting {retry_after}s...", file=sys.stderr)
                time.sleep(retry_after)
                continue

            response.raise_for_status()
            return response.json()
        except requests.RequestException as e:
            print(f"  [!] Request error: {e}", file=sys.stderr)
            raise


def extract_images_from_text(text: str) -> list[str]:
    """Extracts all image URLs in exact document order without duplicate overlapping matches."""
    images = []
    seen_positions = set()
    for match in IMAGE_REGEX.finditer(text):
        url = next(g for g in match.groups() if g is not None)
        if match.start() not in seen_positions:
            seen_positions.add(match.start())
            images.append(url.strip())
    return images


def parse_input_link(user_input: str) -> tuple[str, int]:
    """
    Detects whether the input is an AniList activity link or a forum thread (challenge) link.
    Returns ('activity', id) or ('thread', id). Raw numeric IDs default to 'activity'.
    """
    cleaned = user_input.strip()

    thread_match = re.search(r'anilist\.co/forum/thread/(\d+)', cleaned, re.IGNORECASE)
    if thread_match:
        return "thread", int(thread_match.group(1))

    activity_match = re.search(r'anilist\.co/activity/(\d+)', cleaned, re.IGNORECASE)
    if activity_match:
        return "activity", int(activity_match.group(1))

    if cleaned.isdigit():
        return "activity", int(cleaned)

    raise ValueError(
        f"Could not extract a valid AniList activity or forum thread ID from: '{cleaned}'"
    )


def get_announcement_from_activity(
    session: requests.Session, activity_id: int
) -> tuple[str, str]:
    """
    Fetches a specific AniList activity by ID and extracts the first forum thread link
    and challenge name.
    """
    print(f"[*] Fetching activity ID {activity_id}...")
    res = send_graphql_request(session, QUERY_ACTIVITY_BY_ID, {"id": activity_id})
    act = res.get("data", {}).get("Activity")
    if not act:
        raise ValueError(f"Could not find AniList activity with ID '{activity_id}'.")

    body = act.get("text") or act.get("message") or ""
    if not body:
        raise ValueError(f"Activity {activity_id} has no text content.")

    # Look for Markdown link: [Challenge Name](https://anilist.co/forum/thread/ID)
    md_match = re.search(
        r'\[([^\]]+)\]\(\s*https?://(?:www\.)?anilist\.co/forum/thread/(\d+)[^\)\s]*\s*\)',
        body,
        re.IGNORECASE,
    )
    if md_match:
        raw_name, thread_id = md_match.group(1), md_match.group(2)
        clean_name = re.sub(r'<[^>]+>', '', raw_name).strip(" _*#\t\r\n")
        return thread_id, clean_name

    # Look for HTML link: <a href="...thread/ID">Challenge Name</a>
    html_match = re.search(
        r'<a\b[^>]*href=["\']https?://(?:www\.)?anilist\.co/forum/thread/(\d+)[^"\']*["\'][^>]*>(.*?)</a>',
        body,
        re.IGNORECASE,
    )
    if html_match:
        thread_id, raw_name = html_match.group(1), html_match.group(2)
        clean_name = re.sub(r'<[^>]+>', '', raw_name).strip(" _*#\t\r\n")
        return thread_id, clean_name

    # Fallback for bare link: https://anilist.co/forum/thread/ID
    bare_match = re.search(r'https?://(?:www\.)?anilist\.co/forum/thread/(\d+)', body)
    if bare_match:
        thread_id = bare_match.group(1)
        return thread_id, ""

    raise ValueError(
        f"No forum thread announcement link was found in activity {activity_id}."
    )


def fetch_masterlist_text(session: requests.Session, activity_id: int) -> str:
    res = send_graphql_request(session, QUERY_ACTIVITY_BY_ID, {"id": activity_id})
    act = res.get("data", {}).get("Activity") or {}
    return act.get("text") or act.get("message") or ""


def infer_time_limited_category(challenge_name: str) -> str | None:
    """Infers time-limited subcategory ('monthly', 'seasonal', 'staff picks') from the challenge name."""
    name_lower = challenge_name.lower()
    if any(re.search(rf'\b{m}\b', name_lower) for m in MONTHS):
        return "monthly"
    if any(re.search(rf'\b{s}\b', name_lower) for s in SEASONS):
        return "seasonal"
    if "staff pick" in name_lower:
        return "staff picks"
    return None


def determine_category_from_masterlist(
    masterlist_text: str, forum_id: str, challenge_name: str
) -> str:
    """
    Locates the forum thread link in the masterlist and determines its lowercase category
    based on the preceding section heading.
    """
    match = re.search(rf'/forum/thread/{forum_id}\b', masterlist_text)
    if not match:
        return infer_time_limited_category(challenge_name) or "special"

    text_before = masterlist_text[: match.start()]
    lines = text_before.splitlines()

    raw_heading = ""
    for line in reversed(lines):
        trimmed = line.strip()
        if not trimmed:
            continue
        if "/forum/thread/" in trimmed or trimmed.startswith(("http://", "https://")):
            continue
        if trimmed.startswith("img") or re.match(r"^[-*_=<>\s]+$", trimmed):
            continue

        clean_line = re.sub(r'<[^>]+>', '', trimmed).strip(" #*_~:\t\r\n")

        # Prioritize matching the known Time-Limited section heading directly
        if re.search(r'Current\s*Time[- ]Limited', clean_line, re.IGNORECASE):
            raw_heading = clean_line
            break

        # Only stop at lines that look like actual section headings
        if (
            trimmed.startswith("#")
            or re.match(r'^<h[1-6]\b', trimmed, re.IGNORECASE)
            or re.search(r'\bChallenges?$', clean_line, re.IGNORECASE)
        ):
            raw_heading = clean_line
            break

    clean_heading = raw_heading or ""
    if re.search(r'Current\s*Time[- ]Limited', clean_heading, re.IGNORECASE):
        return infer_time_limited_category(challenge_name) or "time-limited"

    category = re.sub(
        r'\s+Challenges?$', '', clean_heading, flags=re.IGNORECASE
    ).strip()
    return category.lower() if category else "special"


def extract_challenge_points(body: str) -> int | None:
    """Extracts challenge points from text like 'Rewards: 2 Challenge Points & Badge'."""
    patterns = [
        r'Rewards?:?\s*(?:<[^>]+>|[*_`~]|\s)*(\d+)\s*(?:Challenge\s*Points?|pts?|points?)',
        r'Rewards?:?[\s\S]{0,80}?\b(\d+)\s*(?:Challenge\s*Points?|pts?|points?)',
        r'\b(\d+)\s*Challenge\s*Points?\b',
        r'Rewards?:?\s*(?:<[^>]+>|[*_`~]|\s)*(\d+)',
    ]
    for pat in patterns:
        m = re.search(pat, body, re.IGNORECASE)
        if m:
            return int(m.group(1))
    return None


def fetch_thread_details(
    forum_id: str, category: str, session: requests.Session
) -> tuple[str, list[str], int | None]:
    """Fetches thread body, extracts badge images and challenge points."""
    res = send_graphql_request(session, QUERY_THREAD, {"id": int(forum_id)})
    thread = res.get("data", {}).get("Thread")
    if not thread or not thread.get("body"):
        print(f"  [!] Thread {forum_id} body not found or empty.", file=sys.stderr)
        return "", [], None

    title = thread.get("title", "")
    body = thread["body"]

    reward_match = re.search(
        r'(?:__|\*\*|<strong>|<b>)?\s*Rewards?:?\s*(?:__|\*\*|</strong>|</b>)?',
        body,
        re.IGNORECASE,
    )
    if reward_match:
        text_before = body[: reward_match.start()]
        images_before = extract_images_from_text(text_before)
        badges = images_before[3:] if len(images_before) >= 3 else []
    else:
        all_imgs = extract_images_from_text(body)
        badges = all_imgs[3:] if len(all_imgs) >= 3 else []

    if str(category).strip().lower() == "genre":
        all_body_images = extract_images_from_text(body)
        if len(all_body_images) >= 2:
            badges.append(all_body_images[-2])

    points = extract_challenge_points(body)
    return title, badges, points


def main():
    parser = argparse.ArgumentParser(
        description="Process AWC challenge release from an AniList activity or forum thread link and insert into MongoDB."
    )
    parser.add_argument(
        "link",
        nargs="?",
        default=None,
        help="AniList activity link, challenge thread link, or activity ID.",
    )
    args = parser.parse_args()

    user_input = args.link
    if not user_input:
        user_input = input(
            "Enter AniList activity link, challenge thread link, or activity ID: "
        ).strip()
    if not user_input:
        print("[!] Error: No link provided.", file=sys.stderr)
        sys.exit(1)

    link_type, target_id = parse_input_link(user_input)

    # Connect to MongoDB Atlas
    client = MongoClient(MONGO_URI)
    db = get_mongo_db(client)
    challenges_col = db["challenges"]
    badges_col = db["badges"]
    print("[+] Connected to MongoDB Atlas successfully.")

    try:
        with requests.Session() as session:
            if link_type == "thread":
                forum_id = str(target_id)
                challenge_name = ""
                print(f"[+] Using provided Forum Thread ID: {forum_id}")
            else:
                forum_id, challenge_name = get_announcement_from_activity(
                    session, target_id
                )
                print(f"[+] Found Forum Thread ID: {forum_id}")
                if challenge_name:
                    print(f"[+] Challenge Name: {challenge_name}")

            # Special Rule: Gacha thread 67067 is skipped from challenge list and appended to badges only
            if forum_id == GACHA_FORUM_ID:
                print(
                    f"[*] Thread ID is {GACHA_FORUM_ID} (Gacha). Skipping challenge registration, proceeding to badges..."
                )
                _, badges, _ = fetch_thread_details(forum_id, "gacha", session)

                badges_col.update_one(
                    {"badgeId": str(GACHA_FORUM_ID), "media": "anime"},
                    {
                        "$setOnInsert": {"badgeId": str(GACHA_FORUM_ID), "media": "anime"},
                        "$addToSet": {"images": {"$each": badges}},
                    },
                    upsert=True,
                )
                print(
                    f"[+] Appended {len(badges)} badge(s) to MongoDB 'badges' under ID '{GACHA_FORUM_ID}'."
                )
                return

            # Fetch both masterlists to check whether it is Anime or Manga
            print("[*] Fetching Anime and Manga masterlists...")
            anime_masterlist = fetch_masterlist_text(session, ANIME_MASTERLIST_ID)
            manga_masterlist = fetch_masterlist_text(session, MANGA_MASTERLIST_ID)

            in_anime = f"/forum/thread/{forum_id}" in anime_masterlist
            in_manga = f"/forum/thread/{forum_id}" in manga_masterlist

            if in_anime:
                media = "anime"
                masterlist_text = anime_masterlist
                print("[+] Challenge identified in: Anime Masterlist")
            elif in_manga:
                media = "manga"
                masterlist_text = manga_masterlist
                print("[+] Challenge identified in: Manga Masterlist")
            else:
                print(
                    "[!] Thread link not found in either masterlist. Defaulting to Anime.",
                    file=sys.stderr,
                )
                media = "anime"
                masterlist_text = anime_masterlist

            # Initial category pass
            category = determine_category_from_masterlist(
                masterlist_text, forum_id, challenge_name
            )

            # Fetch thread details (badges, points, fallback title)
            thread_title, badges, points = fetch_thread_details(
                forum_id, category, session
            )
            if not challenge_name:
                challenge_name = re.sub(
                    r'^(?:AWC|MRC)\s*:\s*', '', thread_title, flags=re.IGNORECASE
                ).strip()

            # Re-evaluate category if input was a thread link (where challenge_name started empty)
            if category in ("time-limited", "special"):
                inferred = infer_time_limited_category(challenge_name)
                if inferred:
                    category = inferred

            category = category.lower()

            # Fallback points if regex didn't find an explicit number
            if points is None:
                points = 2 if category == "monthly" else 1

            # Determine challenge type
            if category == "monthly":
                challenge_type = "monthly"
            elif len(badges) > 1:
                challenge_type = "multi"
            else:
                challenge_type = "single"

            print(f"[+] Determined Category: {category}")
            print(f"[+] Challenge Name: {challenge_name}")
            print(f"[+] Extracted Points: {points}")
            print(f"[+] Determined Type: {challenge_type}")
            print(f"[+] Found {len(badges)} badge image(s)")

            # Transform & Insert Challenge (mirrors migrate.js structure)
            challenge_doc = {
                "challengeId": str(forum_id),
                "media": media,
                "name": challenge_name,
                "category": category,
                "points": points,
                "type": challenge_type,
            }
            challenges_col.update_one(
                {"challengeId": str(forum_id), "media": media},
                {"$set": challenge_doc},
                upsert=True,
            )
            print(
                f"[+] Upserted challenge '{forum_id}' into MongoDB 'challenges' collection."
            )

            # Transform & Insert Badges (mirrors migrate.js structure)
            badge_doc = {
                "badgeId": str(forum_id),
                "media": media,
                "images": badges,
            }
            badges_col.update_one(
                {"badgeId": str(forum_id), "media": media},
                {"$set": badge_doc},
                upsert=True,
            )
            print(
                f"[+] Upserted badges for '{forum_id}' into MongoDB 'badges' collection."
            )

        print("\nProcess completed successfully!")
    finally:
        client.close()


if __name__ == "__main__":
    main()

