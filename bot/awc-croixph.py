import asyncio
import os
import re
import aiohttp
import discord
from discord.ext import commands
from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient

# ================= CONFIGURATION & ENV =================
load_dotenv()

BOT_TOKEN = os.getenv("BOT_TOKEN")
MONGO_URI = os.getenv("MONGO_URI")
ANNOUNCEMENT_CHANNEL_ID = int(os.getenv("ANNOUNCEMENT_CHANNEL_ID", "1560736309289422918"))
ALERT_USER_ID = int(os.getenv("ALERT_USER_ID", "867289592276189206"))

if not BOT_TOKEN:
    raise ValueError("BOT_TOKEN is missing in your .env file.")
if not MONGO_URI:
    raise ValueError("MONGO_URI is missing in your .env file.")

# Command/script to run locally
SCRIPT_COMMAND = ["python", "../challenges/new_challenge.py"]

ANILIST_API_URL = "https://graphql.anilist.co"
TARGET_ANILIST_USER = "AWC"

# Regex matches AniList forum thread URLs
THREAD_REGEX = re.compile(r"https?://(?:www\.)?anilist\.co/forum/thread/(\d+)")
# =======================================================

# ================= MONGODB SETUP =======================
mongo_client = AsyncIOMotorClient(MONGO_URI)
# Uses the database defined in MONGO_URI, or falls back to 'awc'
db = mongo_client.get_default_database(default="awc")
challenges_col = db["challenges"]
badges_col = db["badges"]


async def challenge_exists(challenge_id: str) -> bool:
    """Checks MongoDB to see if the challenge thread ID has already been recorded."""
    doc = await challenges_col.find_one({"challengeId": str(challenge_id)})
    return doc is not None


async def save_challenge_to_db(challenge_id: str, media: str, details: dict):
    """
    Upserts a challenge into the 'challenges' collection matching migrate.js structure:
    { challengeId, media: 'anime' | 'manga', ...details }
    """
    doc = {
        "challengeId": str(challenge_id),
        "media": media.lower(),
        **details,
    }
    await challenges_col.update_one(
        {"challengeId": str(challenge_id)},
        {"$set": doc},
        upsert=True,
    )
    print(f"[MongoDB] Upserted challenge: {challenge_id} ({media})")


async def save_badge_to_db(badge_id: str, media: str, images):
    """
    Upserts a badge into the 'badges' collection matching migrate.js structure:
    { badgeId, media: 'anime' | 'manga', images }
    """
    doc = {
        "badgeId": str(badge_id),
        "media": media.lower(),
        "images": images,
    }
    await badges_col.update_one(
        {"badgeId": str(badge_id)},
        {"$set": doc},
        upsert=True,
    )
    print(f"[MongoDB] Upserted badge: {badge_id} ({media})")
# =======================================================


intents = discord.Intents.default()
intents.message_content = True  # Required to read crossposted announcement text
bot = commands.Bot(command_prefix="!", intents=intents)

cached_user_id = None


async def get_awc_user_id(session: aiohttp.ClientSession) -> int | None:
    """Fetches and caches the AniList user ID for the username AWC."""
    global cached_user_id
    if cached_user_id:
        return cached_user_id

    query = """
    query ($name: String) {
      User(name: $name) {
        id
      }
    }
    """
    payload = {"query": query, "variables": {"name": TARGET_ANILIST_USER}}
    async with session.post(ANILIST_API_URL, json=payload) as resp:
        if resp.status == 200:
            data = await resp.json()
            cached_user_id = data["data"]["User"]["id"]
            return cached_user_id
    return None


async def get_latest_activity_thread_id(session: aiohttp.ClientSession, user_id: int) -> str | None:
    """Fetches the most recent activity for AWC and extracts the first forum thread ID."""
    query = """
    query ($userId: Int) {
      Page(page: 1, perPage: 1) {
        activities(userId: $userId, sort: ID_DESC) {
          ... on TextActivity {
            text
          }
          ... on MessageActivity {
            message
          }
        }
      }
    }
    """
    payload = {"query": query, "variables": {"userId": user_id}}
    async with session.post(ANILIST_API_URL, json=payload) as resp:
        if resp.status != 200:
            print(f"AniList API error: HTTP {resp.status}")
            return None

        data = await resp.json()
        activities = data.get("data", {}).get("Page", {}).get("activities", [])
        if not activities:
            return None

        first_act = activities[0]
        content = first_act.get("text") or first_act.get("message") or ""

        match = THREAD_REGEX.search(content)
        return match.group(1) if match else None


async def execute_local_script(thread_id: str):
    """
    Executes the local script asynchronously, passing thread_id as an argument
    and forwarding the environment variables (including MONGO_URI).
    """
    env = os.environ.copy()
    process = await asyncio.create_subprocess_exec(
        *SCRIPT_COMMAND,
        str(thread_id),
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        env=env,
    )
    stdout, stderr = await process.communicate()
    return process.returncode, stdout.decode().strip(), stderr.decode().strip()


@bot.event
async def on_ready():
    # Ping MongoDB connection on startup to confirm credentials
    try:
        await mongo_client.admin.command("ping")
        print("[+] Successfully connected to MongoDB Atlas!")
    except Exception as e:
        print(f"[-] MongoDB connection failed: {e}")

    print(f"Logged in as {bot.user} (ID: {bot.user.id})")
    print("Bot is ready and listening for announcements...")


@bot.event
async def on_message(message: discord.Message):
    # 1. Listen ONLY to the designated announcements channel
    if message.channel.id != ANNOUNCEMENT_CHANNEL_ID:
        return

    # 2. Check for @everyone mention
    if not (message.mention_everyone or "@everyone" in message.content):
        return

    # 3. Check for AniList forum thread URL
    discord_match = THREAD_REGEX.search(message.content)
    if not discord_match:
        return

    discord_thread_id = discord_match.group(1)
    print(f"[+] Detected announcement mentioning @everyone with Thread ID: {discord_thread_id}")

    # 4. Check if already present in MongoDB to prevent redundant work
    if await challenge_exists(discord_thread_id):
        print(f"[i] Challenge Thread {discord_thread_id} already exists in MongoDB. Skipping.")
        return

    # 5. Check AniList GraphQL API for user AWC's most recent activity
    async with aiohttp.ClientSession() as session:
        user_id = await get_awc_user_id(session)
        if not user_id:
            print("[-] Failed to resolve AniList user ID.")
            return

        activity_thread_id = await get_latest_activity_thread_id(session, user_id)

    print(f"[i] AniList AWC latest activity Thread ID: {activity_thread_id}")

    # 6. Compare thread IDs
    if activity_thread_id == discord_thread_id:
        print("[!] Thread IDs match! Running local script...")

        # 7. Run the script on local computer (forwarding thread_id & MONGO_URI)
        returncode, stdout, stderr = await execute_local_script(discord_thread_id)

        # 8. Alert user via Discord DM
        alert_user = await bot.fetch_user(ALERT_USER_ID)
        status_msg = "successfully" if returncode == 0 else f"with error code {returncode}"

        report = (
            f"**Script Execution Alert**\n"
            f"• Announcement matched AniList Thread: https://anilist.co/forum/thread/{discord_thread_id}\n"
            f"• Script executed **{status_msg}**.\n"
        )
        if stdout:
            report += f"\n**Output:**\n```{stdout[:400]}```"
        if stderr:
            report += f"\n**Error Output:**\n```{stderr[:400]}```"

        await alert_user.send(report)
        print("[+] Alert sent to user.")
    else:
        print("[-] Thread ID did not match the latest AWC activity. Script will not run.")


if __name__ == "__main__":
    bot.run(BOT_TOKEN)