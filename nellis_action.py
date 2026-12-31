import os
import re
import json
import smtplib
import urllib.request
import urllib.parse
from email.message import EmailMessage
from datetime import datetime, timezone
import google.generativeai as genai

# ==========================================
# CONFIGURATION
# ==========================================
SEARCH_TERMS = [
    "Chicco Fit360", "Fit360 ClearTex", "Evenflo Revolve360 Extend", "Evenflo Revolve360", 
    "Maxi-Cosi Emme 360", "Emme 360", "Britax One4Life", "One4Life ClickTight", 
    "Chicco OneFit LX", "OneFit LX ClearTex", "Chicco", "Gracco", "UPPAbaby Minu V3", 
    "Minu V3", "Joolz Aer2", "Joolz Aer", "Bugaboo Butterfly 2", "Bugaboo Butterfly", 
    "Ergobaby Metro 3", "Metro 3 Deluxe", "Silver Cross Jet 5", "Silver Cross Jet",
    "hitch mount bike rack", "kuat", "thule", "bike hitch rack", "yakima", "hitch mount cargo", 
    "giraffe retractable hose", "Evenflo", "Britax", "UPPAbaby", "Joolz", "Bugaboo", 
    "Ergobaby", "Kids Ride Shotgun", "Child Bike seat", "nuna", "eufy", "grand highlander",
    "toyota grand highlander", "bike stand", "chicco",
    "uppababy",
    "stroller",
    "car seat",
    "thule",
    "bike rack",
    "nuna",
    "ninja",
    "dyson",
    "wireless power bank",
    "pixel 11 pro",
    "dash cam",
    "pixel 11",
    "camping",
    "camping tent",
    "camping chair",
    "yeti cooler",
    "sleeping bag",
    "camping stove",
    "coleman",
    "igloo cooler",
    "greenworks battery",
    "Thule Chariot Cross 2",
    "Burley D'Lite X",
    "Hamax Outback",
    "Burley Encore X",
    "Thule Coaster XT",
    "Burley Bee",
    "Allen Sports Deluxe 2-in-1",
    "InStep Take 2",
    "Retrospec Rover Plus",
    "toy organizer",
    "71 bed rail",
    "christmas outdoor decor",
    "christmas decoration outdoor",
    "outdoor christmas lights",
    "christmas inflatable",
    "new year outdoor decor",
    "power strip",
    "cable management box",
    "outlet cover box",
    "wifi router box",
    "wifi router cabinet",
    "wifi router storage",
    "router storage box",
    "fire pit",
    "fire table",
    "carpet cleaner",
    "collapsible wagon",
    "brezza warmer"
]

NEGATIVE_KEYWORDS = [
    "toy", "turtles", "figure", "costume", "pacifier", "bottle", "nipple", "shirt",
    "pants", "clothes", "shoes", "diaper", "wipes", "action figure", "megazord"
]

def contains_negative(title):
    t = title.lower()
    # Exclude pet or portable carpet cleaners using word boundary check so 'carpet' doesn't match 'pet'
    if "carpet" in t and "cleaner" in t:
        if re.search(r'\b(pet|portable)\b', t):
            return True

    # Exclude fire pit / fire table accessories/parts/covers so only actual backyard fire pits are alerted
    if "fire" in t and ("pit" in t or "table" in t):
        if re.search(r'\b(kindle|tablet|tablets)\b', t):
            return True
        accessory_patterns = [
            r'\bwheel kit\b', r'\bgas log\b', r'\bignitor\b', r'\bburn pot\b',
            r'\bspark screen\b', r'\bglass wind guard\b', r'\bpoker\b', r'\btongs\b',
            r'\bheat deflector\b', r'\bpit ring\b', r'\bring liner\b', r'\bpit liner\b'
        ]
        if any(re.search(pat, t) for pat in accessory_patterns):
            return True
        if re.search(r'\b(cover|mat)\b', t) and not re.search(r'\bwith (cover|mat)\b', t):
            if re.search(r'\bfire pit (cover|mat)\b', t) or re.search(r'\b(cover|mat) (for|for the)\b', t) or t.startswith(('round fire pit cover', 'fire pit cover', 'waterproof fire pit cover')):
                return True
            if not any(k in t for k in ['table', 'burner', 'btu', 'stove', 'wood burning', 'propane', 'gas']):
                return True

    t = t.replace("toy organizer", "")
    t = t.replace("toyota", "")
    # Allow bottle warmer without being blocked by 'bottle' negative keyword
    if "warmer" in t:
        t = t.replace("bottle", "")
    return any(neg.lower() in t for neg in NEGATIVE_KEYWORDS)

GENERIC_BABY_URL = "https://nellisauction.com/search?query=&Taxonomy%20Level%201=Baby&sortBy=retail_price_desc"
DISCOVERY_URL = "https://nellisauction.com/search?query=&sortBy=retail_price_desc"

TARGET_STATE = "TX"

# We must send the Dallas location cookie to force the server to return Dallas items 
# in the first 120 results, otherwise they might get pushed out by Vegas items!
DALLAS_COOKIE = "__shopping-location=eyJzaG9wcGluZ0xvY2F0aW9uIjp7ImlkIjo4LCJuYW1lIjoiRGFsbGFzLCBUWCIsImxvY2F0aW9uUGhvdG8iOlt7ImlkIjo3MSwibG9jYXRpb25JZCI6bnVsbCwicGhvdG9JZCI6NjgsInNob3BwaW5nTG9jYXRpb25JZCI6OCwidmVyc2lvbiI6ImEiLCJwaG90byI6eyJpZCI6NjgsImZvcm1hdCI6ImpwZyIsIm5hbWUiOiJkYWxsYXNfOTAwIiwicHJvcGVydGllcyI6e30sInVybCI6Imh0dHBzOi8vc3RvcmFnZS5nb29nbGVhcGlzLmNvbS9uYS1sb2NhdGlvbi1pbWFnZXMtcHJkL2RhbGxhc185MDAuanBnIn19XX19.cn2%2FN0ykPtStLGbGabNB83w1yVxnRwddipD7C3n4Ohg"

# Retrieve secrets from GitHub Actions environment variables
EMAIL_SENDER = os.environ.get("EMAIL_SENDER")
EMAIL_APP_PASSWORD = os.environ.get("EMAIL_APP_PASSWORD")
EMAIL_RECEIVER = os.environ.get("EMAIL_RECEIVER")
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY")

if GEMINI_API_KEY:
    genai.configure(api_key=GEMINI_API_KEY)

def send_notification(subject, plain_body, html_body=None):
    if not EMAIL_SENDER or not EMAIL_APP_PASSWORD:
        print("Email credentials not set. Skipping email notification.")
        return

    msg = EmailMessage()
    msg.set_content(plain_body)
    
    if html_body:
        msg.add_alternative(html_body, subtype='html')
        
    msg["Subject"] = subject
    msg["From"] = EMAIL_SENDER
    msg["To"] = EMAIL_RECEIVER or EMAIL_SENDER

    try:
        server = smtplib.SMTP_SSL("smtp.gmail.com", 465)
        server.login(EMAIL_SENDER, EMAIL_APP_PASSWORD)
        server.send_message(msg)
        server.quit()
        print("Notification sent successfully!")
    except Exception as e:
        print(f"Failed to send email notification: {e}")

def parse_close_time(value):
    # Nellis sends milliseconds since 1970; it used to send an ISO date string
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(value / 1000, tz=timezone.utc)
    return datetime.strptime(value, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)

def parse_item_metadata(item, retail, current_bid):
    discount_pct = 0
    if retail > 0:
        discount_pct = int(((retail - current_bid) / retail) * 100)
        if discount_pct < 0: discount_pct = 0
        
    close_time_raw = item.get('closeTime')
    time_left_str = ""
    is_urgent = False
    sort_val = float('inf')
    
    if close_time_raw:
        try:
            close_time = parse_close_time(close_time_raw)
            now = datetime.now(timezone.utc)
            diff = close_time - now
            sort_val = diff.total_seconds()
            
            if sort_val > 0:
                hours_left = sort_val / 3600
                if hours_left <= 24:
                    is_urgent = True
                    if hours_left < 1:
                        mins = int(sort_val / 60)
                        time_left_str = f"⏳ Ends in {mins}m!"
                    else:
                        time_left_str = f"⏳ Ends in {int(hours_left)}h!"
                else:
                    days = int(hours_left / 24)
                    time_left_str = f"Ends in {days}d"
            else:
                time_left_str = "Ended"
        except Exception as e:
            print(f"Could not read closing time {close_time_raw!r}: {e}")
            
    return discount_pct, time_left_str, is_urgent, sort_val

def fetch_and_parse(url):
    try:
        # Nellis Auction now uses Remix Single Fetch (TurboStream) with .data endpoints
        api_url = url.replace('/search?', '/search.data?') if '?' in url else url + '.data'
        req = urllib.request.Request(api_url, headers={
            'User-Agent': 'Mozilla/5.0',
            'Cookie': DALLAS_COOKIE
        })
        response = urllib.request.urlopen(req, timeout=15).read().decode('utf-8', errors='ignore')
        data = json.loads(response)
        
        def resolve(item):
            if isinstance(item, int):
                if item < 0: return None
                return item
            if isinstance(item, list):
                if len(item) == 2 and item[0] == "D":
                    return item[1]
                return [resolve(x) for x in item]
            if isinstance(item, dict):
                out = {}
                for k, v in item.items():
                    if k.startswith("_"):
                        key_idx = int(k[1:])
                        key_str = data[key_idx] if 0 <= key_idx < len(data) else k
                        out[key_str] = resolve(data[v]) if isinstance(v, int) and 0 <= v < len(data) else v
                    else:
                        out[k] = resolve(v)
                return out
            return item

        root = resolve(data[0])
        search_data = root.get('routes/search._index') or root.get('routes/search') or {}
        if not search_data:
            for k in root:
                if k.startswith('routes/search'):
                    search_data = root[k]
                    break
        if 'data' in search_data:
            search_data = search_data['data']
            
        products_refs = search_data.get('products', [])
        
        products = []
        for ref in products_refs:
            if isinstance(ref, int) and 0 <= ref < len(data):
                prod = resolve(data[ref])
                if isinstance(prod, dict):
                    # Resolve photos array
                    if 'photos' in prod and isinstance(prod['photos'], list):
                        resolved_photos = []
                        for p in prod['photos']:
                            if isinstance(p, int) and 0 <= p < len(data):
                                resolved_photos.append(resolve(data[p]))
                            elif isinstance(p, dict):
                                resolved_photos.append(p)
                        prod['photos'] = resolved_photos
                    products.append(prod)
        return products
    except Exception as e:
        print(f"Error fetching {url}: {e}")
    return []

def check_nellis_auction():
    print("Checking Nellis Auction for target items (Dallas Cookie Applied)...")
    
    found_items = []
    seen_ids = set()
    
    # 1. Search for individual items
    for term in SEARCH_TERMS:
        encoded_term = urllib.parse.quote_plus(term)
        url = f"https://nellisauction.com/search?query={encoded_term}"
        
        items = fetch_and_parse(url)
        for item in items:
            item_id = item.get('id') or item.get('objectID')
            if not item_id or item_id in seen_ids: continue
            
            loc = item.get('location', {})
            loc_state = loc.get('state', '')
            
            if loc_state.upper() == TARGET_STATE:
                title = item.get('title', 'Unknown Item')
                
                # Strict match: Ensure all words in the search term are in the title
                term_words = term.lower().split()
                if not all(word in title.lower() for word in term_words):
                    continue
                    
                if contains_negative(title):
                    continue
                    
                grade = item.get('grade') or {}
                condition = grade.get('conditionType', {}).get('description', 'Unknown')
                functional = grade.get('functionalType', {}).get('description', 'Unknown')
                damage = grade.get('damageType', {}).get('description', 'Unknown')
                
                if str(condition).lower() == 'used':
                    continue
                if str(damage).lower() not in ['none', 'unknown', '']:
                    continue
                if str(functional).lower() == 'untested':
                    continue

                loc_city = loc.get('city', '')
                retail = item.get('retailPrice', 0)
                current_bid = item.get('currentPrice', 0)
                
                if retail > 0 and current_bid >= retail * 0.33:
                    continue
                    
                seen_ids.add(item_id)
                
                discount_pct, time_left_str, is_urgent, sort_val = parse_item_metadata(item, retail, current_bid)
                
                photos = item.get('photos', [])
                image_url = photos[0].get('url') if photos else 'https://via.placeholder.com/80'
                
                tags = f"Condition: {condition} | Functional: {functional} | Damage: {damage}"
                
                slug = re.sub(r'[^a-zA-Z0-9]+', '-', title).strip('-')
                item_url = f"https://nellisauction.com/p/{slug}/{item_id}"
                
                found_items.append({
                    'category': 'Specific Search',
                    'term': term,
                    'title': title,
                    'city': loc_city,
                    'url': item_url,
                    'image_url': image_url,
                    'retail': retail,
                    'bid': current_bid,
                    'discount_pct': discount_pct,
                    'time_left_str': time_left_str,
                    'is_urgent': is_urgent,
                    'sort_val': sort_val,
                    'tags': tags,
                    'condition': condition,
                    'functional': functional,
                    'damage': damage
                })
                print(f"  -> FOUND (Specific): {title} in {loc_city}, TX!")
                
    # 2. Check the generic Baby category sorted by retail price
    print("\nChecking Generic Baby Category (Highest Retail Price)...")
    baby_items = fetch_and_parse(GENERIC_BABY_URL)
    
    dallas_baby_items = []
    for item in baby_items:
        item_id = item.get('id') or item.get('objectID')
        if not item_id or item_id in seen_ids: continue # don't duplicate if already found
        
        loc = item.get('location', {})
        loc_state = loc.get('state', '')
        
        if loc_state.upper() == TARGET_STATE:
            grade = item.get('grade') or {}
            condition = grade.get('conditionType', {}).get('description', 'Unknown')
            functional = grade.get('functionalType', {}).get('description', 'Unknown')
            damage = grade.get('damageType', {}).get('description', 'Unknown')
            
            if str(condition).lower() == 'used':
                continue
            if str(damage).lower() not in ['none', 'unknown', '']:
                continue
            if str(functional).lower() == 'untested':
                continue

            title = item.get('title', 'Unknown Item')
            
            if contains_negative(title):
                continue
                
            loc_city = loc.get('city', '')
            retail = item.get('retailPrice', 0)
            current_bid = item.get('currentPrice', 0)
            
            if retail > 0 and current_bid >= retail * 0.33:
                continue
                
            seen_ids.add(item_id)
            
            discount_pct, time_left_str, is_urgent, sort_val = parse_item_metadata(item, retail, current_bid)
            
            photos = item.get('photos', [])
            image_url = photos[0].get('url') if photos else 'https://via.placeholder.com/80'
            
            tags = f"Condition: {condition} | Functional: {functional} | Damage: {damage}"
            
            slug = re.sub(r'[^a-zA-Z0-9]+', '-', title).strip('-')
            item_url = f"https://nellisauction.com/p/{slug}/{item_id}"
            
            dallas_baby_items.append({
                'category': 'Top Baby Item',
                'term': 'Generic Baby Category',
                'title': title,
                'city': loc_city,
                'url': item_url,
                'image_url': image_url,
                'retail': retail,
                'bid': current_bid,
                'discount_pct': discount_pct,
                'time_left_str': time_left_str,
                'is_urgent': is_urgent,
                'sort_val': sort_val,
                'tags': tags,
                'condition': condition,
                'functional': functional,
                'damage': damage
            })
            
    # Include the first 4 products OR products with retail >= $300
    selected_baby_items = []
    for i, item in enumerate(dallas_baby_items):
        if i < 4 or item['retail'] >= 300:
            selected_baby_items.append(item)
            print(f"  -> FOUND (Baby Cat): {item['title']} - Retail ${item['retail']}")
            
    if selected_baby_items:
        found_items.extend(selected_baby_items)

    # 3. AI Discovery
    if GEMINI_API_KEY:
        print("\nRunning AI Discovery...")
        discovery_items = fetch_and_parse(DISCOVERY_URL)
        candidates = []
        for item in discovery_items:
            item_id = item.get('id') or item.get('objectID')
            if not item_id or item_id in seen_ids: continue
            
            loc = item.get('location', {})
            loc_state = loc.get('state', '')
            if loc_state.upper() != TARGET_STATE: continue
            
            title = item.get('title', 'Unknown Item')
            if contains_negative(title): continue
            
            retail = item.get('retailPrice', 0)
            current_bid = item.get('currentPrice', 0)
            
            discount_pct, time_left_str, is_urgent, sort_val = parse_item_metadata(item, retail, current_bid)
            
            if discount_pct >= 60:
                grade = item.get('grade') or {}
                condition = grade.get('conditionType', {}).get('description', 'Unknown')
                functional = grade.get('functionalType', {}).get('description', 'Unknown')
                damage = grade.get('damageType', {}).get('description', 'Unknown')
                
                if str(condition).lower() == 'used': continue
                if str(damage).lower() not in ['none', 'unknown', '']: continue
                if str(functional).lower() == 'untested': continue
                
                loc_city = loc.get('city', '')
                photos = item.get('photos', [])
                image_url = photos[0].get('url') if photos else 'https://via.placeholder.com/80'
                tags = f"Condition: {condition} | Functional: {functional} | Damage: {damage}"
                slug = re.sub(r'[^a-zA-Z0-9]+', '-', title).strip('-')
                
                candidates.append({
                    'id': item_id,
                    'category': 'AI Discovery',
                    'term': 'AI Recommendation',
                    'title': title,
                    'city': loc_city,
                    'url': f"https://nellisauction.com/p/{slug}/{item_id}",
                    'image_url': image_url,
                    'retail': retail,
                    'bid': current_bid,
                    'discount_pct': discount_pct,
                    'time_left_str': time_left_str,
                    'is_urgent': is_urgent,
                    'sort_val': sort_val,
                    'tags': tags,
                    'condition': condition,
                    'functional': functional,
                    'damage': damage
                })
        
        if candidates:
            # Randomly shuffle or just take top 150
            import random
            random.shuffle(candidates)
            sample_candidates = candidates[:150]
            candidate_json = json.dumps([{ 'id': c['id'], 'title': c['title'], 'retail': c['retail'], 'bid': c['bid'] } for c in sample_candidates])
            
            prompt = f"""
            You are a personal shopper. I am a senior developer aged 35 living in Dallas. My hobbies are mountain biking, travelling, hiking, and running. I also have a 4 month old baby girl.
            From the following JSON list of auction items, select up to 10 items that I would find incredibly useful or interesting based on my profile. 
            Return ONLY a JSON array of the string IDs of the selected items. Do not include markdown formatting like ```json.
            
            Items:
            {candidate_json}
            """
            model = genai.GenerativeModel('gemini-3.6-flash')
            try:
                response = model.generate_content(prompt)
                raw_text = response.text.strip().strip('```json').strip('```').strip()
                selected_ids = json.loads(raw_text)
                for c in sample_candidates:
                    if str(c['id']) in [str(i) for i in selected_ids]:
                        seen_ids.add(c['id'])
                        found_items.append(c)
                        print(f"  -> AI FOUND: {c['title']} ({c['discount_pct']}% OFF)")
            except Exception as e:
                print("AI parsing failed:", e)

    # 4. Send Notification
    if found_items:
        # Sort items by retail price high to low
        found_items.sort(key=lambda x: x['retail'], reverse=True)
        
        subject = f"📦 Nellis Auction Alert: {len(found_items)} items found!"
        
        body_lines = ["The following items matching your criteria were found:\n"]
        for item in found_items:
            body_lines.append(f"- {item['title']}")
            body_lines.append(f"  Search Term: {item['term']}")
            body_lines.append(f"  Retail Price: ${item['retail']} | Current Bid: ${item['bid']}")
            body_lines.append(f"  Details: {item['tags']}")
            body_lines.append(f"  Location: {item['city']}, TX")
            body_lines.append(f"  Link: {item['url']}\n")
            
        body_lines.append("Act fast! Auctions close quickly.")
        plain_body = "\n".join(body_lines)
        
        html_body = """
        <html>
        <head>
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <meta name="color-scheme" content="light dark">
          <meta name="supported-color-schemes" content="light dark">
          <style>
            :root {
              color-scheme: light dark;
            }
            body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f7f6; margin: 0; padding: 15px; }
            .container { max-width: 800px; margin: 0 auto; background: #ffffff; padding: 20px; border-radius: 8px; box-shadow: 0 4px 6px rgba(0,0,0,0.1); }
            h2 { color: #2c3e50; border-bottom: 2px solid #3498db; padding-bottom: 10px; margin-top: 0; }
            h3 { color: #2980b9; margin-top: 25px; border-bottom: 1px solid #eee; padding-bottom: 5px; font-size: 18px; }
            table { border-collapse: separate; border-spacing: 0 12px; width: 100%; margin-top: 10px; }
            tr { background-color: #ffffff; box-shadow: 0 2px 4px rgba(0,0,0,0.05); border: 1px solid #e0e0e0; }
            tr:hover { background-color: #fafafa; }
            td { padding: 15px; border: none; text-align: left; }
            a { color: #2980b9; text-decoration: none; font-weight: bold; }
            a:hover { text-decoration: underline; color: #1a5276; }
            .tag-group { display: flex; flex-wrap: wrap; gap: 6px; }
            .tag { display: inline-block; padding: 4px 10px; border-radius: 12px; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; }
            .tag-cond { background-color: #e1f5fe; color: #0277bd; border: 1px solid #b3e5fc; }
            .tag-func { background-color: #e8f5e9; color: #2e7d32; border: 1px solid #c8e6c9; }
            .tag-dmg { background-color: #fff3e0; color: #ef6c00; border: 1px solid #ffe0b2; }
            .tag-dmg-none { background-color: #f3e5f5; color: #6a1b9a; border: 1px solid #e1bee7; }
            .footer { margin-top: 20px; padding-top: 15px; border-top: 1px solid #eee; text-align: center; color: #7f8c8d; font-size: 0.9em; }
            
            /* Responsive Styles */
            @media screen and (max-width: 600px) {
              body { padding: 5px !important; }
              .container { padding: 10px !important; }
              td { padding: 12px !important; }
            }
            
            /* Dark Mode Support */
            @media (prefers-color-scheme: dark) {
              body { background-color: #121212 !important; color: #e0e0e0 !important; }
              .container { background-color: #1e1e1e !important; box-shadow: none !important; border: 1px solid #333 !important; }
              h2 { color: #64b5f6 !important; border-bottom-color: #64b5f6 !important; }
              h3 { color: #64b5f6 !important; border-bottom-color: #333 !important; }
              th { background-color: #2c2c2c !important; color: #fff !important; border-color: #444 !important; }
              td { border-color: #444 !important; color: #e0e0e0 !important; }
              tr:nth-child(even) { background-color: #252525 !important; }
              tr:hover { background-color: #2a2a2a !important; }
              a { color: #64b5f6 !important; }
              a:hover { color: #90caf9 !important; }
              td:before { color: #aaa !important; }
              .tag-cond { background-color: #01579b !important; color: #e1f5fe !important; border-color: #0277bd !important; }
              .tag-func { background-color: #1b5e20 !important; color: #e8f5e9 !important; border-color: #2e7d32 !important; }
              .tag-dmg { background-color: #e65100 !important; color: #fff3e0 !important; border-color: #ef6c00 !important; }
              .tag-dmg-none { background-color: #4a148c !important; color: #f3e5f5 !important; border-color: #6a1b9a !important; }
              .footer { color: #aaa !important; border-top-color: #333 !important; }
            }
          </style>
        </head>
        <body>
          <div class="container">
            <h2>📦 Nellis Auction Alert</h2>
            <p>The following items matching your criteria were found:</p>
        """
        
        found_items.sort(key=lambda x: x.get('sort_val', float('inf')))
        
        normal_items = []
        ai_items = []
        for item in found_items:
            if item.get('category') == 'AI Discovery':
                ai_items.append(item)
            else:
                normal_items.append(item)
                
        def get_item_category(term, title):
            text = (term + " " + title).lower()
            if any(k in text for k in ["bike", "thule", "kuat", "yakima", "shotgun", "retrospec", "burley", "hamax", "allen", "instep"]):
                return "🚲 Bike Related"
            if any(k in text for k in ["fit360", "revolve360", "emme 360", "one4life", "onefit", "car seat", "nuna", "gracco"]):
                return "💺 Car Seat Related"
            if any(k in text for k in ["chicco", "uppababy", "minu", "joolz", "bugaboo", "ergobaby", "stroller", "baby", "crib", "toy organizer", "bed rail", "brezza", "warmer", "toddler", "child proof"]):
                return "🍼 Baby Related"
            if any(k in text for k in ["dash cam", "highlander", "pacifica", "car"]):
                return "🚗 Car Related"
            if any(k in text for k in ["pixel", "power bank", "phone", "power strip", "cable management", "router"]):
                return "📱 Phone & Electronics"
            if any(k in text for k in ["camping", "yeti", "sleeping bag", "coleman", "igloo", "tent", "wagon"]):
                return "🏕️ Camping Related"
            if any(k in text for k in ["christmas", "new year"]):
                return "🎄 Holiday & Seasonal"
            if any(k in text for k in ["ninja", "dyson", "eufy", "giraffe", "greenworks", "fire pit", "fire table", "carpet cleaner", "cleaner", "outlet cover", "outlet box"]):
                return "🏡 Home & Outdoor"
            return "📦 Other Finds"

        def generate_html_section(item_list):
            out_html = ""
            items_by_city = {}
            for it in item_list:
                city = it.get('city', 'Unknown Location')
                if city not in items_by_city:
                    items_by_city[city] = {}
                    
                cat = get_item_category(it.get('term', ''), it.get('title', ''))
                if cat not in items_by_city[city]:
                    items_by_city[city][cat] = []
                items_by_city[city][cat].append(it)
                
            for city, cat_dict in items_by_city.items():
                out_html += f"<h3>📍 {city}, TX</h3>"
                
                # Sort categories alphabetically
                for cat in sorted(cat_dict.keys()):
                    items = cat_dict[cat]
                    out_html += f"<h4 style='color: #2980b9; margin-top: 15px; margin-bottom: 5px; font-size: 16px; border-bottom: 1px dashed #ccc; padding-bottom: 3px;'>{cat}</h4>"
                    
                    tier_80, tier_60, tier_other = [], [], []
                    for item in items:
                        discount = item.get('discount_pct', 0)
                        if discount >= 80: tier_80.append(item)
                        elif discount >= 60: tier_60.append(item)
                        else: tier_other.append(item)
                            
                    for tier_name, tier_items in [("🔥 Over 80% OFF", tier_80), ("💰 Over 60% OFF", tier_60), ("📉 Other Deals", tier_other)]:
                        if not tier_items: continue
                        out_html += f"<h5 style='color: #e67e22; margin-top: 10px; margin-bottom: 5px; font-size: 14px;'>{tier_name}</h5>"
                        out_html += "<table><tbody>"
                        for item in tier_items:
                            dmg_class = "tag-dmg-none" if str(item['damage']).lower() == "none" else "tag-dmg"
                            img_url = item.get('image_url', 'https://via.placeholder.com/80')
                            urgency_html = f'<span style="color: #e74c3c; font-weight: bold;">{item["time_left_str"]}</span> &nbsp;&bull;&nbsp; ' if item.get('is_urgent') else f'<span>{item.get("time_left_str", "")}</span> &nbsp;&bull;&nbsp; ' if item.get("time_left_str") else ""
                            discount_html = f'<span style="background: #e8f5e9; color: #2e7d32; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 11px;">🔥 {item["discount_pct"]}% OFF</span>' if item.get("discount_pct", 0) > 0 else ""
                            
                            out_html += f"""
                                <tr>
                                  <td>
                                    <table width="100%" cellpadding="0" cellspacing="0" border="0">
                                      <tr>
                                        <td width="90" valign="top" style="padding-right: 12px; width: 90px;">
                                          <img src="{img_url}" style="width: 80px; height: 80px; object-fit: contain; border-radius: 4px; display: block; border: 1px solid #ddd;" alt="item thumbnail" />
                                        </td>
                                        <td valign="top">
                                          <div style="font-size: 15px; font-weight: bold; margin-bottom: 6px;">
                                            <a href="{item['url']}" target="_blank">{item['title']}</a> {discount_html}
                                          </div>
                                          <div style="font-size: 13px; color: #555; margin-bottom: 8px; line-height: 1.4;">
                                            {urgency_html}<strong>Retail:</strong> <span style="color: #27ae60;">${item['retail']}</span> &nbsp;&bull;&nbsp; 
                                            <strong>Bid:</strong> <span style="color: #e74c3c;">${item['bid']}</span> <br/>
                                            <strong>Search Term:</strong> {item['term']}
                                          </div>
                                          <div class="tag-group">
                                            <span class="tag tag-cond">Cond: {item['condition']}</span>
                                            <span class="tag tag-func">Func: {item['functional']}</span>
                                            <span class="tag {dmg_class}">Dmg: {item['damage']}</span>
                                          </div>
                                        </td>
                                      </tr>
                                    </table>
                                  </td>
                                </tr>
                            """
                        out_html += "</tbody></table>"
            return out_html

        if normal_items:
            html_body += generate_html_section(normal_items)
            
        if ai_items:
            html_body += f"<h2 style='color: #8e44ad; border-bottom: 2px solid #9b59b6; margin-top: 40px; padding-bottom: 10px;'>🤖 AI Personal Shopper</h2>"
            html_body += generate_html_section(ai_items)
        html_body += """
              </tbody>
            </table>
            <div class="footer">
              Act fast! Auctions close quickly.<br>
              <em>Automated Nellis Auction Monitor</em>
            </div>
          </div>
        </body>
        </html>
        """
        
        send_notification(subject, plain_body, html_body)
        print(f"\nFinished. Found {len(found_items)} items total. Notification sent.")
    else:
        print("\nFinished. No items found in Dallas/TX matching criteria.")

if __name__ == "__main__":
    check_nellis_auction()
