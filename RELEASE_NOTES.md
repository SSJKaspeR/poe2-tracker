# PoE2 Tracker — release notes

Free, open source companion app for Path of Exile 2. Not affiliated with or endorsed by Grinding Gear Games.

**Install:** download `PoE2-Tracker-Setup-<version>.exe` below. The installer is not signed yet: Windows
SmartScreen shows a warning — click "More info" then "Run anyway". Once installed, the app updates itself
(footer: "Restart to update").

## New in 0.1.4

- **Pictures in the AI chat**: under each answer, the calculations the AI made are drawn — a respec on a small
  passive tree (path to take in green, points removed in red), a support swap as a gem link, an item tested in a
  slot — each with the key numbers before → after. Nodes the AI names show on a small tree too. Click the tree to
  open it on the big passive tree.

## New in 0.1.3

- **Your gear** (Build tab): one visual card instead of four blocks of text — a tile per slot (upgrade rank and
  gain, quick wins, empty sockets), the chosen slot's details below. Fractured lines are never "replace first".
- **Why these stats**: the main skill's damage types as one bar, and an explanation when damage is gained as extra
  or converted (e.g. chaos gained from all damage: base damage of any type counts).
- **Skill used for calculations**: shown on the Character card, with every skill's DPS; pick another one and all
  advice follows it.
- **Trade search**: the "only upgrades" minimum follows the stats you keep; a base type proposed for your level
  (any base can be picked); minimum weapon DPS; a note on what the ranking estimates.
- **Respec plan** on the passive tree: remove some points, take others, and see the points, every line lost and
  gained, and your key numbers before → after.
- **Support gems** as a visual link: what each support brings, better supports with a DPS bar, the link after the
  change with every key number before → after.
- **AI chat** knows more: damage gained as extra / converted, every skill's DPS, the guide you follow, your gear's
  quick wins, your maps; it can test any respec on the tree and points you to the app's tools.

## New in 0.1.2

- The installed version and the update state always show at the bottom right (they could stay blank).
- Settings: installed version and a "Check for updates" button.

## New in 0.1.1

- **Passive tree** (Build tab): your tree drawn from Path of Building. Click any node: PoB calculates what taking it
  (shortest path) or removing it would change. "Show PoB suggestions" highlights the best next points and the
  points that bring the least. Nodes the AI talks about can be shown on the tree ("Show on the passive tree").
- **Trade upgrade search**: at most 3 prefixes and 3 suffixes (2 + 2 for jewels), shown with P/S badges and a
  counter, so searches no longer ask for an impossible item.
- **Text size** in Settings (90 % to 150 %).

## What's inside

- Map tracking from Client.txt: time per map, deaths, sessions (rush maps, pinnacle boss, hideout crafting)
- Economy: strategies, loot and profit per hour with poe.ninja prices
- Build: import your Path of Building code, item comparison (Ctrl+C on the item in game, then Ctrl+Shift+C), gear check, guide comparison
  (gear, passive tree, gems), trade upgrade search opened on the official trade site
- Loot filter: priced items your filter hides
- Optional AI explanations (your Claude or OpenAI key, or a free local Ollama model): build coach, a chat about your build that tests ideas with Path of Building, item comparisons; off by default
- In-game overlay: current map, profit per hour, item verdicts over the game (clicks go through it; game in Windowed or Windowed Fullscreen)
- Interface in English or French, settings panel (language, automatic updates, comparison shortcut), app icon
- Calculation engine: Path of Building Community (PoE 2) v0.26.0, with Path of Exile 2 1.0 support (new passive tree, Duelist ascendancies, 1.0 gems), unmodified, MIT — see THIRD_PARTY_NOTICES.md
