-- PoE2 Tracker — headless Path of Building bridge
--
-- Runs the unmodified Path of Building (PoE 2) engine without a UI and answers
-- newline-delimited JSON requests on stdin. Every response is one line on stdout
-- prefixed with RESPONSE_PREFIX; anything PoB prints is redirected to stderr.
--
-- Must be started with the PoB `src/` directory as the working directory, and
-- with LUA_PATH including PoB's `runtime/lua/` folder.
--
-- Request:  {"id": 1, "cmd": "stats"}
-- Response: @@POB@@{"id": 1, "ok": true, "result": {...}}

local RESPONSE_PREFIX = "@@POB@@"

local realStdout = io.stdout
local function log(...)
	local parts = {}
	for i = 1, select("#", ...) do
		parts[#parts + 1] = tostring((select(i, ...)))
	end
	io.stderr:write(table.concat(parts, "\t"), "\n")
end

-- PoB prints a lot during startup; keep stdout clean for the protocol.
print = log

-- HeadlessWrapper ends with io.read on startup errors; make that non-blocking.
local realRead = io.read
io.read = function(...)
	return nil
end

dofile("HeadlessWrapper.lua")

io.read = realRead

---------------------------------------------------------------------------
-- zlib via FFI (the headless SimpleGraphic stubs return empty strings)
---------------------------------------------------------------------------
local ffi = require("ffi")
ffi.cdef([[
typedef unsigned long uLongf;
int compress2(unsigned char *dest, uLongf *destLen, const unsigned char *source, unsigned long sourceLen, int level);
int uncompress(unsigned char *dest, uLongf *destLen, const unsigned char *source, unsigned long sourceLen);
unsigned long compressBound(unsigned long sourceLen);
]])

local zlib
do
	local candidates = ffi.os == "Windows" and { "zlib1", "z", "zlib" } or { "z", "libz.so.1" }
	for _, name in ipairs(candidates) do
		local ok, lib = pcall(ffi.load, name)
		if ok then
			zlib = lib
			break
		end
	end
end

function Deflate(data)
	if not zlib then return nil, "zlib not available" end
	local bound = zlib.compressBound(#data)
	local buf = ffi.new("unsigned char[?]", bound)
	local len = ffi.new("uLongf[1]", bound)
	local rc = zlib.compress2(buf, len, data, #data, 9)
	if rc ~= 0 then return nil, "compress2 failed: " .. rc end
	return ffi.string(buf, len[0])
end

function Inflate(data)
	if not zlib then return nil, "zlib not available" end
	local size = math.max(#data * 8, 65536)
	for _ = 1, 8 do
		local buf = ffi.new("unsigned char[?]", size)
		local len = ffi.new("uLongf[1]", size)
		local rc = zlib.uncompress(buf, len, data, #data)
		if rc == 0 then
			return ffi.string(buf, len[0])
		elseif rc == -5 then -- Z_BUF_ERROR: output buffer too small
			size = size * 4
		else
			return nil, "uncompress failed: " .. rc
		end
	end
	return nil, "uncompress: output too large"
end

local json = require("dkjson")

---------------------------------------------------------------------------
-- Helpers
---------------------------------------------------------------------------

-- Player stats exposed to the app. Missing values are omitted.
local STAT_KEYS = {
	-- Offence
	"TotalDPS", "CombinedDPS", "TotalDotDPS", "AverageHit", "Speed", "CritChance", "CritMultiplier", "HitChance",
	"AreaOfEffectRadiusMetres",
	-- Defence
	"Life", "LifeUnreserved", "EnergyShield", "Mana", "ManaUnreserved", "Spirit", "SpiritUnreserved",
	"Armour", "Evasion", "Ward", "TotalEHP",
	"FireResist", "ColdResist", "LightningResist", "ChaosResist",
	"FireResistOverCap", "ColdResistOverCap", "LightningResistOverCap", "ChaosResistOverCap",
	"EffectiveBlockChance", "EffectiveSpellBlockChance",
	"PhysicalMaximumHitTaken", "FireMaximumHitTaken", "ColdMaximumHitTaken", "LightningMaximumHitTaken",
	"ChaosMaximumHitTaken",
	-- Sustain / utility
	"LifeRegenRecovery", "LifeLeechGainRate", "EnergyShieldRegenRecovery", "ManaRegenRecovery",
	"EffectiveMovementSpeedMod",
	-- Costs of the main skill (sustain)
	"ManaCost", "ManaPerSecondCost",
	-- Attributes
	"Str", "Dex", "Int",
}

local function pickStats(output)
	local out = {}
	if not output then return out end
	for _, key in ipairs(STAT_KEYS) do
		local v = output[key]
		if type(v) == "number" and v == v and v ~= math.huge and v ~= -math.huge then
			out[key] = v
		end
	end
	return out
end

local function requireBuild()
	if not build or not build.calcsTab or not build.calcsTab.mainOutput then
		error("no build loaded")
	end
end

local function buildInfo()
	local info = {
		className = build.spec and build.spec.curClassName or nil,
		ascendancy = build.spec and build.spec.curAscendClassName or nil,
		level = build.characterLevel,
		mainSkill = nil,
	}
	local env = build.calcsTab.mainEnv
	if env and env.player and env.player.mainSkill and env.player.mainSkill.activeEffect then
		local grant = env.player.mainSkill.activeEffect.grantedEffect
		info.mainSkill = grant and grant.name or nil
	end
	return info
end

local function equippedItems()
	local items = {}
	for _, slot in ipairs(build.itemsTab.orderedSlots) do
		if not slot.inactive and slot.selItemId and slot.selItemId ~= 0 then
			local item = build.itemsTab.items[slot.selItemId]
			if item then
				items[#items + 1] = {
					slot = slot.slotName,
					name = item.name,
					rarity = item.rarity,
					base = item.baseName,
				}
			end
		end
	end
	return items
end

-- PoB changed its class constructors (new("Item", raw) → new("Item"):Item(raw)); support both.
local function newItem(raw)
	local cls = common.classes and common.classes.Item
	if cls and rawget(cls, "Item") then
		return new("Item"):Item(raw)
	end
	return new("Item", raw)
end

local function decodeBuildCode(code)
	code = code:gsub("%s", "")
	local raw = common.base64.decode((code:gsub("-", "+"):gsub("_", "/")))
	if not raw or #raw == 0 then error("invalid build code (base64)") end
	local xml, err = Inflate(raw)
	if not xml or #xml == 0 then error("invalid build code (zlib): " .. tostring(err)) end
	return xml
end

local function encodeBuildCode(xml)
	local compressed, err = Deflate(xml)
	if not compressed then error(err) end
	return (common.base64.encode(compressed):gsub("+", "-"):gsub("/", "_"))
end

local function diff(base, new)
	local d = {}
	for key, after in pairs(new) do
		local before = base[key]
		if before ~= nil and math.abs(after - before) > 1e-9 then
			d[key] = { before = before, after = after, delta = after - before }
		end
	end
	return d
end

local function resultFor(output)
	return { stats = pickStats(output) }
end

---------------------------------------------------------------------------
-- Commands
---------------------------------------------------------------------------
local commands = {}

function commands.ping()
	return { pong = true, version = launch and launch.versionNumber or nil }
end

function commands.new_build()
	newBuild()
	return { info = buildInfo(), stats = pickStats(build.calcsTab.mainOutput) }
end

function commands.load_xml(req)
	assert(type(req.xml) == "string", "xml required")
	-- PoB keeps the previous build (and only shows a popup) when the XML is not a
	-- PoE 2 build: check it first so a bad code is reported, never silently ignored.
	local dbXML, errMsg = common.xml.ParseXML(req.xml)
	if not dbXML or not dbXML[1] then
		error("invalid build code (not a Path of Building build): " .. tostring(errMsg or "empty"))
	end
	if dbXML[1].elem ~= "PathOfBuilding2" then
		error("invalid build code: this is not a Path of Exile 2 build (" .. tostring(dbXML[1].elem) .. ")")
	end
	loadBuildFromXML(req.xml, req.name or "Imported")
	requireBuild()
	return { info = buildInfo(), stats = pickStats(build.calcsTab.mainOutput), items = equippedItems() }
end

function commands.load_code(req)
	assert(type(req.code) == "string", "code required")
	local xml = decodeBuildCode(req.code)
	return commands.load_xml({ xml = xml, name = req.name })
end

function commands.export_code()
	requireBuild()
	local xml = build:SaveDB("code")
	return { code = encodeBuildCode(xml) }
end

function commands.export_xml()
	requireBuild()
	return { xml = build:SaveDB("code") }
end

function commands.stats()
	requireBuild()
	return { info = buildInfo(), stats = pickStats(build.calcsTab.mainOutput), items = equippedItems() }
end

-- Compare an item (raw text as copied with Ctrl+C in game) against the
-- currently equipped item in the same slot.
function commands.compare_item(req)
	requireBuild()
	assert(type(req.itemText) == "string", "itemText required")
	local item = newItem(req.itemText)
	if not item.base then error("unrecognised item") end
	item:NormaliseQuality()
	item:BuildModList()
	local slotName = req.slot or item:GetPrimarySlot()
	local calcFunc, baseOutput = build.calcsTab:GetMiscCalculator()
	local newOutput = calcFunc({ repSlotName = slotName, repItem = item })
	local before = pickStats(baseOutput)
	local after = pickStats(newOutput)
	return {
		slot = slotName,
		item = { name = item.name, rarity = item.rarity, base = item.baseName },
		before = before,
		after = after,
		diff = diff(before, after),
	}
end

-- Equip an item (raw text) in its slot, replacing what is there, and recalculate.
function commands.equip_item(req)
	requireBuild()
	assert(type(req.itemText) == "string", "itemText required")
	local item = newItem(req.itemText)
	if not item.base then error("unrecognised item") end
	-- No NormaliseQuality here: the equipped item keeps its real quality.
	if not item.quality then item.quality = 0 end
	local slotName = req.slot or item:GetPrimarySlot()
	local slot = build.itemsTab.slots[slotName]
	if not slot then error("unknown slot " .. tostring(slotName)) end
	build.itemsTab:AddItem(item, true)
	slot:SetSelItemId(item.id)
	build.itemsTab:PopulateSlots()
	build.buildFlag = true
	runCallback("OnFrame")
	return { slot = slotName, info = buildInfo(), stats = pickStats(build.calcsTab.mainOutput), items = equippedItems() }
end

-- Value of a trade stat on an item ("+# to maximum Life" on "+90 to maximum Life" → 90;
-- "Adds # to # Fire Damage" → average of the two, as the trade site does). nil if absent.
local function currentTradeValue(item, tradeId, text)
	local kind = tradeId:match("^(%a+)%.")
	local lists = kind == "implicit" and { item.implicitModLines } or kind == "explicit" and { item.explicitModLines } or nil
	if not lists or not text then return nil end
	local t = text:gsub("%s*%(Local%)", "")
	local pat = "^" .. t:gsub("([%^%$%(%)%%%.%[%]%*%-%?])", "%%%1"):gsub("%%%+#", "#"):gsub("#", "([%%+%%-]?[%%d%%.]+)") .. "$"
	local total
	for _, list in ipairs(lists) do
		for _, ml in ipairs(list or {}) do
			local line = (ml.line or ""):gsub("^%b{}", ""):gsub("%s+$", "")
			local caps = { line:match(pat) }
			if #caps > 0 then
				local sum = 0
				for _, c in ipairs(caps) do sum = sum + (tonumber(c) or 0) end
				total = (total or 0) + sum / #caps
			end
		end
	end
	return total
end

-- Ordinary bases of the same kind as an item (same type and defences), with what the base
-- itself brings, the one PoB would pick for the character's level, and the current one.
local function baseChoices(item, charLevel)
	if not item.base or not data.itemBases then return nil end
	local list = {}
	for name, base in pairs(data.itemBases) do
		local tags = base.tags or {}
		if base.type == item.base.type and base.subType == item.base.subType
			and not base.hidden and not tags.not_for_sale and not tags.runeforged then
			local w, a = base.weapon, base.armour
			list[#list + 1] = {
				-- PoB keys bases by their game path: the trade site wants the name.
				name = base.name or name,
				level = base.req and base.req.level or 0,
				implicit = base.implicit,
				dps = w and ((w.PhysicalMin or 0) + (w.PhysicalMax or 0)) / 2 * (w.AttackRateBase or 1) or nil,
				aps = w and w.AttackRateBase or nil,
				crit = w and w.CritChanceBase or nil,
				armour = a and a.Armour or nil, evasion = a and a.Evasion or nil, energyShield = a and a.EnergyShield or nil,
			}
		end
	end
	table.sort(list, function(x, y) return x.level < y.level end)
	-- Only for weapons and armour: on jewellery the implicit matters, not the base.
	-- Weapons: highest base DPS; armour: highest total defence; ties: the higher level.
	local best, bestScore
	if item.base.weapon or item.base.armour then
		for _, b in ipairs(list) do
			if b.level <= charLevel then
				local score = b.dps or ((b.armour or 0) + (b.evasion or 0) + (b.energyShield or 0))
				if not bestScore or score >= bestScore then best, bestScore = b.name, score end
			end
		end
	end
	return { list = list, best = best, current = item.baseName, characterLevel = charLevel }
end

-- Best ordinary base of the same type/subType the character can wear.
local function bestBaseFor(item, charLevel)
	if not item.base or not data.itemBases then return nil end
	-- Jewellery: the implicit matters, not the base level.
	if not item.base.weapon and not item.base.armour then return nil end
	local best, bestName
	for name, base in pairs(data.itemBases) do
		local tags = base.tags or {}
		if base.type == item.base.type and base.subType == item.base.subType
			and not base.hidden and not tags.not_for_sale and not tags.runeforged then
			local req = base.req and base.req.level or 0
			if req <= charLevel and (not best or req > (best.req and best.req.level or 0)) then
				best, bestName = base, name
			end
		end
	end
	if not best then return nil end
	return { name = best.name or bestName, level = best.req and best.req.level or 0 }
end

-- Raw facts about each equipped item, for the "gear check" (the app applies the rules).
function commands.audit_items()
	requireBuild()
	local charLevel = build.characterLevel or 1
	local out = {}
	for _, slot in ipairs(build.itemsTab.orderedSlots) do
		if not slot.inactive and slot.selItemId and slot.selItemId ~= 0 then
			local item = build.itemsTab.items[slot.selItemId]
			if item and item.base then
				local filled = 0
				for _, rune in ipairs(item.runes or {}) do
					if rune and rune ~= "None" and rune ~= "" then filled = filled + 1 end
				end
				-- PoB may infer runes from "(rune)" lines; count those lines as a fallback.
				filled = math.max(filled, math.min(#(item.runeModLines or {}), item.itemSocketCount or 0))
				local best = bestBaseFor(item, charLevel)
				out[#out + 1] = {
					slot = slot.slotName,
					name = item.name,
					rarity = item.rarity,
					base = item.baseName,
					corrupted = item.corrupted and true or false,
					mirrored = item.mirrored and true or false,
					itemLevel = item.itemLevel,
					quality = item.quality or 0,
					maxQuality = item.base.quality or 0,
					baseLevel = item.base.req and item.base.req.level or 0,
					sockets = item.itemSocketCount or 0,
					socketLimit = item.base.socketLimit or 0,
					runesFilled = filled,
					explicitLines = #(item.explicitModLines or {}),
					-- PoE 2: rare = 3 prefixes + 3 suffixes (jewels 4 in total), magic = 1 + 1.
					affixLimit = (item.affixLimit and item.affixLimit > 0) and item.affixLimit
						or (item.rarity == "RARE" and (item.type == "Jewel" and 4 or 6))
						or (item.rarity == "MAGIC" and 2) or 0,
					bestBase = best,
				}
			end
		end
	end
	return { characterLevel = charLevel, items = out }
end

-- Mod line text with ranges resolved ("+(80-100) to maximum Life" → "+90 to maximum Life").
local function resolvedLines(modLines)
	local out = {}
	for _, ml in ipairs(modLines or {}) do
		if not ml.disabled then
			local line = ml.line
			if ml.range then
				line = itemLib.applyRange(ml.line, ml.range, ml.valueScalar) or ml.line
			end
			line = line:gsub("%^x%x%x%x%x%x%x", ""):gsub("%^%d", "")
			if not itemLib.isZeroValueLine(line) then out[#out + 1] = line end
		end
	end
	return out
end

-- Every equipped item with its raw text (re-usable with compare_item) and its mod lines.
function commands.items_detail()
	requireBuild()
	local out = {}
	for _, slot in ipairs(build.itemsTab.orderedSlots) do
		if not slot.inactive and slot.selItemId and slot.selItemId ~= 0 then
			local item = build.itemsTab.items[slot.selItemId]
			if item and item.base then
				local ok, raw = pcall(function() return item:BuildRaw() end)
				out[#out + 1] = {
					slot = slot.slotName,
					name = item.name,
					title = item.title,
					rarity = item.rarity,
					base = item.baseName,
					raw = ok and raw or item.raw,
					implicits = resolvedLines(item.implicitModLines),
					explicits = resolvedLines(item.explicitModLines),
					runes = resolvedLines(item.runeModLines),
				}
			end
		end
	end
	return { items = out }
end

-- Allocated passives (class, ascendancy, keystones, notables, small nodes, jewel sockets).
function commands.tree_detail()
	requireBuild()
	local nodes = {}
	local used = 0
	for id, node in pairs(build.spec.allocNodes) do
		local t = node.type
		if t ~= "ClassStart" and t ~= "AscendClassStart" and t ~= "OnlyImage" then
			local kind = node.ascendancyName and "ascendancy"
				or (t == "Keystone" and "keystone")
				or (t == "Notable" and "notable")
				or (t == "Socket" and "jewel")
				or "normal"
			if not node.ascendancyName then used = used + 1 end
			nodes[#nodes + 1] = { id = id, name = node.dn, kind = kind }
		end
	end
	return {
		className = build.spec.curClassName,
		ascendancy = build.spec.curAscendClassName,
		pointsUsed = used,
		nodes = nodes,
	}
end

-- Skill gems by socket group: active skills with their supports, level and quality.
function commands.skills_detail()
	requireBuild()
	local groups = {}
	for _, group in ipairs(build.skillsTab.socketGroupList) do
		local gems = {}
		for _, gem in ipairs(group.gemList or {}) do
			local granted = gem.gemData and gem.gemData.grantedEffect
				or (gem.skillId and data.skills[gem.skillId])
			local name = (granted and granted.name) or gem.nameSpec
			local spec = tostring(gem.nameSpec or "")
			-- A gem PoB no longer knows (removed from the game, e.g. Lightning Penetration in 1.0)
			-- keeps its internal id ("SupportLightningPenetrationPlayer"): give it a readable name.
			-- An internal id looks like "SupportLightningPenetrationPlayer": capitals inside, no space.
			local raw = tostring(name or spec)
			local idLike = not raw:find(" ") and raw:match("^%u%l+%u") ~= nil
			local removed = not gem.gemData and (not granted or not granted.name or idLike)
			if removed and idLike then
				name = raw:gsub("^Support", ""):gsub("Player$", ""):gsub("(%l)(%u)", "%1 %2")
				spec = raw
			end
			if name and name ~= "" then
				gems[#gems + 1] = {
					name = name,
					level = gem.level or 0,
					quality = gem.quality or 0,
					support = (not removed and granted and granted.support) and true or (removed and spec:find("^Support") ~= nil),
					enabled = gem.enabled ~= false,
					removed = removed or nil,
				}
			end
		end
		if #gems > 0 then
			groups[#groups + 1] = {
				label = group.label,
				slot = group.slot,
				enabled = group.enabled ~= false,
				gems = gems,
			}
		end
	end
	return { groups = groups }
end

---------------------------------------------------------------------------
-- Trade upgrade search (PoB's own weighted trade query generator, without UI)
---------------------------------------------------------------------------
local DEFAULT_STAT_WEIGHTS = {
	{ stat = "FullDPS", weightMult = 1.0 },
	{ stat = "TotalEHP", weightMult = 0.5 },
}

local tradeGenerator
local tradeTexts
local tradePositive
local tradeAffix

-- Prefix or suffix of each trade stat hash (PoE 2 rares: 3 + 3, jewels 2 + 2).
-- A hash found on both kinds of mod takes the kind it is most often.
local function affixByHash()
	if tradeAffix then return tradeAffix end
	local counts = {}
	for _, group in ipairs({ "Item", "Jewel", "Exclusive", "Desecrated" }) do
		for _, mod in pairs(data.itemMods[group] or {}) do
			if (mod.type == "Prefix" or mod.type == "Suffix") and mod.tradeHashes then
				for hash in pairs(mod.tradeHashes) do
					local key = tostring(hash)
					counts[key] = counts[key] or { Prefix = 0, Suffix = 0 }
					counts[key][mod.type] = counts[key][mod.type] + 1
				end
			end
		end
	end
	tradeAffix = {}
	for key, c in pairs(counts) do
		tradeAffix[key] = c.Prefix >= c.Suffix and "prefix" or "suffix"
	end
	return tradeAffix
end

local function affixOf(tradeId)
	if not tradeId or not tradeId:find("^explicit%.") then return nil end
	local hash = tradeId:match("stat_(%d+)")
	return hash and affixByHash()[hash] or nil
end
local function getTradeGenerator()
	if not tradeGenerator then
		-- PoB changed its class constructors (new("X", args) → new("X"):X(args)); support both.
		local queryTab = { itemsTab = build.itemsTab }
		local ok, gen = pcall(function() return new("TradeQueryGenerator"):TradeQueryGenerator(queryTab) end)
		tradeGenerator = ok and gen or new("TradeQueryGenerator", queryTab)
		tradeTexts, tradePositive = {}, {}
		for _, mods in pairs(tradeGenerator.modData) do
			for _, entry in pairs(mods) do
				if entry.tradeMod then
					tradeTexts[entry.tradeMod.id] = entry.tradeMod.text
					if entry.usePositiveSign then tradePositive[entry.tradeMod.id] = true end
				end
			end
		end
	end
	-- The generator reads items from the build that is loaded now.
	tradeGenerator.itemsTab = build.itemsTab
	tradeGenerator.queryTab = { itemsTab = build.itemsTab }
	return tradeGenerator
end

-- Which stats would improve this slot the most, as weights for a trade search.
function commands.trade_weights(req)
	requireBuild()
	local slot = build.itemsTab.slots[req.slot]
	if not slot then error("unknown slot " .. tostring(req.slot)) end
	-- PoB tests stats on the equipped item's base; an empty slot would be tested on a jewel base.
	if not slot.selItemId or slot.selItemId == 0 then
		error("equip an item in " .. req.slot .. " first: stats are tested on its base type")
	end
	local gen = getTradeGenerator()
	local query, queryErr
	gen.requesterCallback = function(_, json, err) query, queryErr = json, err end
	gen.requesterContext = nil
	gen.tradeTypeIndex = 4 -- "online"
	gen.lastMaxPrice, gen.lastMaxPriceTypeIndex, gen.lastMaxLevel = nil, nil, nil
	gen.calcContext = {}
	gen:StartQuery(slot, {
		statWeights = req.statWeights or DEFAULT_STAT_WEIGHTS,
		includeCorrupted = false,
		includeMirrored = false,
		includeRunes = false,
		jewelType = "Base",
	})
	if not gen.calcContext.co then
		error("no trade search possible for " .. req.slot)
	end
	local guard = 0
	while gen.calcContext.co do
		gen:OnFrame()
		guard = guard + 1
		if guard > 100000 then error("trade weight generation did not finish") end
	end
	if queryErr then error(queryErr) end
	-- PoB passes the query as a table now (it used to be a JSON string): accept both.
	local parsed = type(query) == "table" and query or json.decode(query or "{}") or {}
	-- Older PoB wrapped it as { query = … }.
	local q = parsed.query or parsed
	local category = q.filters and q.filters.type_filters and q.filters.type_filters.filters
		and q.filters.type_filters.filters.category and q.filters.type_filters.filters.category.option
	local minWeight = q.stats and q.stats[1] and q.stats[1].value and q.stats[1].value.min
	local weights = {}
	for _, w in ipairs(gen.modWeights or {}) do
		local typical = w.weight ~= 0 and math.floor(w.meanStatDiff / w.weight + 0.5) or 0
		weights[#weights + 1] = {
			tradeId = w.tradeModId,
			text = tradeTexts[w.tradeModId] or w.tradeModId,
			weight = w.weight,
			score = w.meanStatDiff,
			typical = typical,
			affix = affixOf(w.tradeModId),
		}
	end
	local current = slot.selItemId and slot.selItemId ~= 0 and build.itemsTab.items[slot.selItemId]
	-- What the current item has of each stat: the app's minimum is the current item's weighted
	-- sum over the stats the player keeps, so "only upgrades" stays right whatever they pick.
	if current then
		for _, w in ipairs(weights) do w.current = currentTradeValue(current, w.tradeId, w.text) end
	end
	local weapon = current and current.weaponData and current.weaponData[1]
	return {
		slot = req.slot,
		category = category,
		minWeight = minWeight,
		base = current and current.baseName or nil,
		weights = weights,
		weaponDps = weapon and {
			total = weapon.TotalDPS or 0, physical = weapon.PhysicalDPS or 0, elemental = weapon.ElementalDPS or 0,
		} or nil,
		bases = current and baseChoices(current, build.characterLevel or 1) or nil,
	}
end

-- Trade stat text + value → item mod line ("+# to maximum Life", 90 → "+90 to maximum Life").
local function tradeLine(tradeId, text, value)
	local line = text:gsub("%s*%(Local%)", "")
	-- "Adds # to # Fire Damage": the trade site filters on the average of the two values.
	if line:find("# to #", 1, true) then
		local low = math.max(1, math.floor(value * 0.6 + 0.5))
		local high = math.max(low, math.floor(value * 2 - low + 0.5))
		return (line:gsub("# to #", low .. " to " .. high, 1))
	end
	local positive = value >= 0 and (tradePositive and tradePositive[tradeId] or line:match("^#%%? to ") ~= nil)
	if line:find("+#", 1, true) then
		line = line:gsub("+#", (value >= 0 and "+" or "") .. tostring(value), 1)
	elseif positive then
		line = line:gsub("#", "+" .. tostring(value), 1)
	else
		line = line:gsub("#", tostring(value), 1)
	end
	return line
end

-- What an item with these stats would change in this slot (PoB), to preview a custom search.
function commands.trade_preview(req)
	requireBuild()
	local slot = build.itemsTab.slots[req.slot]
	if not slot then error("unknown slot " .. tostring(req.slot)) end
	local current = slot.selItemId and slot.selItemId ~= 0 and build.itemsTab.items[slot.selItemId]
	local base = req.base or (current and current.baseName)
	if not base then error("no base type for " .. req.slot) end
	local lines = { "Rarity: Rare", "Upgrade Preview", base, "--------" }
	getTradeGenerator()
	for _, m in ipairs(req.mods or {}) do
		lines[#lines + 1] = tradeLine(m.tradeId, m.text, m.value)
	end
	-- Lines kept as they are (e.g. the resistances of the current item).
	for _, l in ipairs(req.keepLines or {}) do
		lines[#lines + 1] = l
	end
	local item = newItem(table.concat(lines, "\n"))
	if not item.base then error("unrecognised base " .. tostring(base)) end
	local calcFunc, baseOutput = build.calcsTab:GetMiscCalculator()
	local newOutput = calcFunc({ repSlotName = req.slot, repItem = item })
	local before = pickStats(baseOutput)
	local after = pickStats(newOutput)
	return { slot = req.slot, lines = { unpack(lines, 5) }, before = before, after = after, diff = diff(before, after) }
end

-- Empty rune sockets of the equipped items, and what each compatible rune / soul core would
-- change if socketed there (every empty socket filled, within the rune's limit).
function commands.rune_options(req)
	requireBuild()
	local charLevel = build.characterLevel or 1
	local calcFunc, baseOutput = build.calcsTab:GetMiscCalculator()
	local before = pickStats(baseOutput)
	local out = {}
	for _, slot in ipairs(build.itemsTab.orderedSlots) do
		if not slot.inactive and slot.selItemId and slot.selItemId ~= 0 and (not req.slot or req.slot == slot.slotName) then
			local item = build.itemsTab.items[slot.selItemId]
			local sockets = item and item.base and item.itemSocketCount or 0
			local empty = {}
			for i = 1, sockets do
				local r = item.runes[i]
				if not r or r == "None" or r == "" then empty[#empty + 1] = i end
			end
			if #empty > 0 then
				local okRaw, raw = pcall(function() return item:BuildRaw() end)
				local options = {}
				for _, rune in ipairs(build.itemsTab:GetValidRunesForItem(item)) do
					if rune.name ~= "None" and (rune.req or 0) <= charLevel then
						local copy = newItem(okRaw and raw or item.raw)
						if copy.base then
							local filled = 0
							for _, i in ipairs(empty) do
								if not rune.limit or filled < rune.limit then
									copy.runes[i] = rune.name
									filled = filled + 1
								end
							end
							copy:UpdateRunes()
							copy:BuildModList()
							local after = pickStats(calcFunc({ repSlotName = slot.slotName, repItem = copy }))
							options[#options + 1] = {
								name = rune.name,
								kind = rune.type,
								lines = rune.lines,
								level = rune.req or 0,
								count = filled,
								diff = diff(before, after),
							}
						end
					end
				end
				out[#out + 1] = { slot = slot.slotName, item = item.name, sockets = sockets, empty = #empty, options = options }
			end
		end
	end
	return { characterLevel = charLevel, before = before, slots = out }
end

-- What each mod line of the equipped items brings: the item is recalculated without the
-- line (PoB skips disabled lines). Implicit and explicit lines; runes are covered elsewhere.
function commands.mod_impact(req)
	requireBuild()
	local calcFunc, baseOutput = build.calcsTab:GetMiscCalculator()
	local before = pickStats(baseOutput)
	local out = {}
	for _, slot in ipairs(build.itemsTab.orderedSlots) do
		if not slot.inactive and slot.selItemId and slot.selItemId ~= 0 and (not req.slot or req.slot == slot.slotName) then
			local item = build.itemsTab.items[slot.selItemId]
			if item and item.base and not item.base.flask then
				local okRaw, raw = pcall(function() return item:BuildRaw() end)
				local lines = {}
				for _, group in ipairs({ { "implicit", "implicitModLines" }, { "explicit", "explicitModLines" } }) do
					local kind, field = group[1], group[2]
					for i, ml in ipairs(item[field] or {}) do
						if not ml.disabled then
							local text = resolvedLines({ ml })[1]
							-- The item text without this line (BuildRaw may prefix it with {tags}).
							local rawLines, removed = {}, false
							for rl in ((okRaw and raw or item.raw) .. "\n"):gmatch("(.-)\r?\n") do
								if not removed and (rl == ml.line or rl:sub(-#ml.line - 1) == "}" .. ml.line) then
									removed = true
								else
									rawLines[#rawLines + 1] = rl
								end
							end
							if removed and kind == "implicit" then
								-- Keep the "Implicits: N" count in step, or PoB reads the next line as an implicit.
								for k, rl in ipairs(rawLines) do
									local n = rl:match("^Implicits: (%d+)$")
									if n then rawLines[k] = "Implicits: " .. math.max(0, tonumber(n) - 1) break end
								end
							end
							if text and removed then
								local copy = newItem(table.concat(rawLines, "\n"))
								if copy.base then
									copy:BuildModList()
									local after = pickStats(calcFunc({ repSlotName = slot.slotName, repItem = copy }))
									lines[#lines + 1] = { kind = kind, text = text, crafted = ml.crafted and true or false, fractured = ml.fractured and true or nil, diff = diff(after, before) }
								end
							end
						end
					end
				end
				out[#out + 1] = { slot = slot.slotName, item = item.name, rarity = item.rarity, lines = lines }
			end
		end
	end
	return { before = before, items = out }
end

-- Passive points: used vs available, with Path of Building's own counting (level - 1 +
-- quest points + bonus points; weapon set points apart). Quest points are assumed all
-- collected once the character is past the campaign level.
local function passivePoints()
	local used, ascUsed, _, _, ws1, ws2 = build.spec:CountAllocNodes()
	local out = build.calcsTab.mainOutput or {}
	local level = build.characterLevel or 1
	local acts = build.acts or {}
	local lastAct = acts[#acts] or { level = 1, questPoints = 0 }
	local extra = out.ExtraPoints or 0
	return {
		used = used - math.min(ws1 or 0, ws2 or 0),
		available = (level - 1) + (lastAct.questPoints or 0) + extra,
		questPoints = lastAct.questPoints or 0,
		campaignLevel = lastAct.level or 1,
		level = level,
		ascendancyUsed = ascUsed or 0,
	}
end

function commands.passive_points()
	requireBuild()
	return passivePoints()
end

-- Passive tree suggestions: every unallocated node reachable within `maxDepth` points
-- (with its path), every allocated node that can be removed with what depends on it
-- (up to 4 points), and a few swaps (remove + add) checked by PoB as a whole.
local function nodeInfo(node)
	return {
		id = node.id,
		name = node.dn or node.name,
		kind = node.isKeystone and "keystone" or node.isNotable and "notable" or (node.type == "Socket" and "jewel") or "small",
		stats = node.sd or {},
	}
end

function commands.tree_options(req)
	requireBuild()
	local spec = build.spec
	local maxDepth = tonumber(req.maxDepth) or 5
	local calcFunc, baseOutput = build.calcsTab:GetMiscCalculator()
	local before = pickStats(baseOutput)
	local used = spec:CountAllocNodes()
	local adds = {}
	for _, node in pairs(spec.nodes) do
		if not node.alloc and node.modKey and node.modKey ~= "" and not node.ascendancyName and node.path
			and #node.path > 0 and #node.path <= maxDepth and node.type ~= "ClassStart" and node.type ~= "AscendClassStart" then
			local set = {}
			local pathNames = {}
			for _, p in ipairs(node.path) do
				set[p] = true
				if p ~= node then pathNames[#pathNames + 1] = p.dn end
			end
			local info = nodeInfo(node)
			info.cost = #node.path
			info.via = pathNames
			info.diff = diff(before, pickStats(calcFunc({ addNodes = set })))
			info.pathIds = {}
			for _, p in ipairs(node.path) do info.pathIds[#info.pathIds + 1] = p.id end
			adds[#adds + 1] = info
		end
	end
	local removes = {}
	for _, node in pairs(spec.allocNodes) do
		if node.type ~= "ClassStart" and node.type ~= "AscendClassStart" and not node.ascendancyName
			and (node.allocMode or 0) == 0 and node.modKey and node.modKey ~= "" and node.depends and #node.depends <= 4 then
			local set = {}
			local ok = true
			for _, dep in ipairs(node.depends) do
				if dep.ascendancyName or (dep.allocMode or 0) ~= 0 then ok = false end
				set[dep] = true
				set[dep.id] = true
			end
			if ok then
				local info = nodeInfo(node)
				info.cost = #node.depends
				info.diff = diff(before, pickStats(calcFunc({ removeNodes = set })))
				info.ids = {}
				for _, dep in ipairs(node.depends) do info.ids[#info.ids + 1] = dep.id end
				removes[#removes + 1] = info
			end
		end
	end
	return { before = before, used = used, level = build.characterLevel or 1, points = passivePoints(), adds = adds, removes = removes }
end

-- The passive tree to draw: every node with its position, kind, stats and links, and
-- which ones the build has allocated. Other classes' ascendancies are left out.
function commands.tree_layout()
	requireBuild()
	local spec = build.spec
	local myAsc = spec.curAscendClassName
	local nodes = {}
	for id, node in pairs(spec.nodes) do
		local asc = node.ascendancyName
		if node.x and node.y and node.type ~= "OnlyImage" and not node.isProxy
			and not (node.group and node.group.isProxy) and (not asc or asc == myAsc) then
			local links = {}
			for _, other in ipairs(node.linked or {}) do
				local oa = other.ascendancyName
				if other.id > id and other.x and other.type ~= "OnlyImage" and (not oa or oa == myAsc) and asc == oa then
					links[#links + 1] = other.id
				end
			end
			local info = nodeInfo(node)
			nodes[#nodes + 1] = {
				id = id,
				x = math.floor(node.x + 0.5),
				y = math.floor(node.y + 0.5),
				name = info.name,
				kind = node.type == "ClassStart" and "start" or node.type == "AscendClassStart" and "start"
					or (node.isMastery and "mastery") or info.kind,
				stats = info.stats,
				alloc = node.alloc and true or nil,
				asc = asc and true or nil,
				attr = node.isAttribute and true or nil,
				links = links,
			}
		end
	end
	return { nodes = nodes, points = passivePoints(), ascendancy = myAsc }
end

-- What allocating (with the shortest path) or removing (with the nodes that hang on it) one
-- node would change, calculated by PoB.
function commands.node_impact(req)
	requireBuild()
	local spec = build.spec
	local node = spec.nodes[tonumber(req.node)]
	if not node then error("unknown passive node #" .. tostring(req.node)) end
	local calcFunc, baseOutput = build.calcsTab:GetMiscCalculator()
	local before = pickStats(baseOutput)
	local info = nodeInfo(node)
	info.allocated = node.alloc and true or false
	if node.type == "ClassStart" or node.type == "AscendClassStart" then
		info.error = "start"
		return info
	end
	if node.alloc then
		local set, ids = {}, {}
		for _, dep in ipairs(node.depends or { node }) do
			set[dep] = true
			set[dep.id] = true
			ids[#ids + 1] = dep.id
		end
		info.cost = -#ids
		info.pathIds = ids
		info.diff = diff(before, pickStats(calcFunc({ removeNodes = set })))
	else
		if not node.path or #node.path == 0 then
			info.error = "unreachable"
			return info
		end
		local set, ids = {}, {}
		for _, p in ipairs(node.path) do
			set[p] = true
			ids[#ids + 1] = p.id
		end
		info.cost = #ids
		info.pathIds = ids
		info.diff = diff(before, pickStats(calcFunc({ addNodes = set })))
	end
	info.before = before
	return info
end

-- Remove some allocated nodes and add others (by id), as one change: the real result of a respec.
function commands.tree_swap(req)
	requireBuild()
	local spec = build.spec
	local calcFunc, baseOutput = build.calcsTab:GetMiscCalculator()
	local add, remove = {}, {}
	for _, id in ipairs(req.add or {}) do
		local n = spec.nodes[tonumber(id)]
		if n then add[n] = true end
	end
	for _, id in ipairs(req.remove or {}) do
		local n = spec.nodes[tonumber(id)]
		if n then remove[n] = true remove[n.id] = true end
	end
	local before = pickStats(baseOutput)
	return { diff = diff(before, pickStats(calcFunc({ addNodes = add, removeNodes = remove }))) }
end

-- A respec plan: remove some allocated nodes (and what hangs on them) and take others (with
-- the shortest path), calculated together. Returns the nodes really removed / taken, the
-- lines lost and gained, and what changes on the character.
function commands.tree_plan(req)
	requireBuild()
	local spec = build.spec
	local calcFunc, baseOutput = build.calcsTab:GetMiscCalculator()
	local removeSet, removed = {}, {}
	for _, id in ipairs(req.remove or {}) do
		local n = spec.nodes[tonumber(id)]
		if n and n.alloc and n.type ~= "ClassStart" and n.type ~= "AscendClassStart" then
			for _, dep in ipairs(n.depends or { n }) do
				if not removeSet[dep] then
					removeSet[dep] = true
					removeSet[dep.id] = true
					removed[#removed + 1] = dep
				end
			end
		end
	end
	local addSet, added = {}, {}
	for _, id in ipairs(req.add or {}) do
		local n = spec.nodes[tonumber(id)]
		if n and not n.alloc then
			for _, p in ipairs(n.path or { n }) do
				if not addSet[p] and not p.alloc then
					addSet[p] = true
					added[#added + 1] = p
				end
			end
		end
	end
	local function lines(list)
		local out = {}
		for _, n in ipairs(list) do
			for _, line in ipairs(n.sd or {}) do out[#out + 1] = line end
		end
		return out
	end
	local function ids(list)
		local out = {}
		for _, n in ipairs(list) do out[#out + 1] = n.id end
		return out
	end
	local before = pickStats(baseOutput)
	local after = pickStats(calcFunc({ addNodes = addSet, removeNodes = removeSet }))
	return {
		removedIds = ids(removed), addedIds = ids(added),
		lost = lines(removed), gained = lines(added),
		before = before, diff = diff(before, after),
	}
end

-- Support gems of the main skill: what each current support brings (disabled → recalculated),
-- what each compatible support not used elsewhere would add, and the best replacements.
function commands.support_options(req)
	requireBuild()
	local skills = build.skillsTab
	local group = skills.socketGroupList[build.mainSocketGroup]
	if not group or not group.gemList then error("no main skill") end
	local actives = group.displaySkillList or {}
	if not actives[1] then error("no active skill in the main skill group") end
	local mainName = actives[1].activeEffect and actives[1].activeEffect.grantedEffect and actives[1].activeEffect.grantedEffect.name
	local calcFunc, baseOutput = build.calcsTab:GetMiscCalculator()
	local before = pickStats(baseOutput)
	local function calc() return pickStats(calcFunc(nil)) end

	-- PoE 2: a support gem can only be used once on the character.
	local usedIds = {}
	for _, g in ipairs(skills.socketGroupList) do
		for _, gem in ipairs(g.gemList or {}) do
			if gem.gemData and gem.gemData.grantedEffect and gem.gemData.grantedEffect.support then usedIds[gem.gemData.id] = true end
		end
	end

	local current = {}
	for i, gem in ipairs(group.gemList) do
		if gem.gemData and gem.gemData.grantedEffect and gem.gemData.grantedEffect.support and gem.enabled ~= false then
			gem.enabled = false
			local without = calc()
			gem.enabled = true
			local fam = gem.gemData.gemFamily
			current[#current + 1] = {
				index = i, name = gem.gemData.name, id = gem.gemData.id, diff = diff(without, before),
				family = type(fam) == "table" and table.concat(fam, ", ") or fam,
			}
		end
	end

	local function instanceFor(gemData)
		return {
			level = skills:ProcessGemLevel(gemData), quality = 0, count = 1, enabled = true,
			enableGlobal1 = true, enableGlobal2 = true,
			gemId = gemData.id, nameSpec = gemData.name, skillId = gemData.grantedEffectId, gemData = gemData,
		}
	end

	local candidates = {}
	for gemId, gemData in pairs(data.gems) do
		local ge = gemData.grantedEffect
		if ge and ge.support and not usedIds[gemId] and not ge.hidden then
			local ok = false
			for _, a in ipairs(actives) do
				if calcLib.canGrantedEffectSupportActiveSkill(ge, a) then ok = true break end
			end
			if ok then
				local inst = instanceFor(gemData)
				table.insert(group.gemList, inst)
				local after = calc()
				table.remove(group.gemList)
				candidates[#candidates + 1] = {
					id = gemId, name = gemData.name, tier = (gemData.Tier and gemData.Tier > 0) and gemData.Tier or nil,
					family = type(gemData.gemFamily) == "table" and table.concat(gemData.gemFamily, ", ") or gemData.gemFamily,
					lineage = (gemData.tags and gemData.tags.lineage) and true or false,
					reqStr = gemData.reqStr or 0, reqDex = gemData.reqDex or 0, reqInt = gemData.reqInt or 0,
					diff = diff(before, after),
				}
			end
		end
	end

	-- Replacements: the candidates the app found best (ids), each in place of each current support.
	local swaps = {}
	for _, id in ipairs(req.tryIds or {}) do
		local gemData = data.gems[id]
		if gemData then
			for _, cur in ipairs(current) do
				local slotGem = group.gemList[cur.index]
				group.gemList[cur.index] = instanceFor(gemData)
				local after = calc()
				group.gemList[cur.index] = slotGem
				swaps[#swaps + 1] = { remove = cur.name, add = gemData.name, addId = id, diff = diff(before, after) }
			end
		end
	end
	return { skill = mainName, before = before, current = current, candidates = candidates, swaps = swaps }
end

---------------------------------------------------------------------------
-- Knowledge for the AI chat: the build in detail, and the game data PoB ships (looked up, never guessed)
---------------------------------------------------------------------------
local function num(t, k)
	local v = t and t[k]
	if type(v) == "number" and v == v and v ~= math.huge and v ~= -math.huge then return v end
	return nil
end

-- Damage the main skill gains as extra or converts to another type ("Gain 40% of Damage as
-- Extra Chaos", conversions), with where it comes from: it explains why stats of one type
-- also raise another (base damage of any type feeds a "gain as extra chaos").
local DAMAGE_TYPES = { "Physical", "Fire", "Cold", "Lightning", "Chaos" }
local GAIN_SOURCES = { "", "Physical", "Fire", "Cold", "Lightning", "Elemental", "NonChaos", "Chaos" }
local function damageGains()
	local env = build.calcsTab.mainEnv
	local skill = env and env.player and env.player.mainSkill
	if not skill or not skill.skillModList then return {} end
	local list, cfg = skill.skillModList, skill.skillCfg
	local out = {}
	for _, kind in ipairs({ "GainAs", "ConvertTo" }) do
		for _, to in ipairs(DAMAGE_TYPES) do
			for _, from in ipairs(GAIN_SOURCES) do
				if from ~= to then
					local name = from .. "Damage" .. kind .. to
					local ok, rows = pcall(function() return list:Tabulate("BASE", cfg, name) end)
					if ok and rows and #rows > 0 then
						local total, sources, seen = 0, {}, {}
						for _, row in ipairs(rows) do
							total = total + (row.value or 0)
							local mod = row.mod or {}
							local label
							for _, tag in ipairs(mod) do
								if type(tag) == "table" and tag.effectName then label = tag.effectName end
							end
							label = label or tostring(mod.source or ""):gsub("^[^:]*:", ""):gsub("^%d+:", "")
							if label ~= "" and not seen[label] then
								seen[label] = true
								sources[#sources + 1] = label
							end
						end
						if total > 0 then
							out[#out + 1] = { kind = kind == "GainAs" and "gain" or "convert", from = from == "" and "All" or from, to = to, pct = total, sources = sources }
						end
					end
				end
			end
		end
	end
	return out
end

-- Every skill group with an active skill, and the DPS it would have as the main skill (what
-- all the app's calculations use). The main skill is put back afterwards.
function commands.skill_choices()
	requireBuild()
	local skills = build.skillsTab
	local current = build.mainSocketGroup
	local list = {}
	for i, group in ipairs(skills.socketGroupList or {}) do
		local name
		for _, gem in ipairs(group.gemList or {}) do
			local granted = gem.gemData and gem.gemData.grantedEffect
			if gem.enabled ~= false and granted and not granted.support and granted.name then
				name = name or granted.name
			end
		end
		if name and group.enabled ~= false then
			list[#list + 1] = { group = i, name = name, label = group.label ~= "" and group.label or nil, slot = group.slot, main = i == current }
		end
	end
	for _, entry in ipairs(list) do
		build.mainSocketGroup = entry.group
		build.buildFlag = true
		runCallback("OnFrame")
		local out = build.calcsTab.mainOutput
		entry.dps = num(out, "CombinedDPS") or 0
		local env = build.calcsTab.mainEnv
		local skill = env and env.player and env.player.mainSkill
		local grant = skill and skill.activeEffect and skill.activeEffect.grantedEffect
		entry.calculated = grant and grant.name or entry.name
	end
	build.mainSocketGroup = current
	build.buildFlag = true
	runCallback("OnFrame")
	return { groups = list, main = current }
end

-- Use another skill group as the main skill: every calculation follows it.
function commands.set_main_skill(req)
	requireBuild()
	local group = tonumber(req.group)
	local groups = build.skillsTab.socketGroupList or {}
	if not group or not groups[group] then error("unknown skill group " .. tostring(req.group)) end
	build.mainSocketGroup = group
	build.buildFlag = true
	runCallback("OnFrame")
	return { info = buildInfo(), stats = pickStats(build.calcsTab.mainOutput), items = equippedItems() }
end

-- Where the main skill's damage comes from, and what protects the character.
function commands.build_breakdown()
	requireBuild()
	local out = build.calcsTab.mainOutput
	local src = type(out.MainHand) == "table" and out.MainHand or out
	local types, total = {}, 0
	for _, t in ipairs({ "Physical", "Fire", "Cold", "Lightning", "Chaos" }) do
		local v = num(src, t .. "HitAverage")
		if v and v > 0 then
			types[#types + 1] = { type = t, average = v }
			total = total + v
		end
	end
	for _, d in ipairs(types) do d.share = total > 0 and d.average / total or 0 end
	local offence = {
		hitDps = num(out, "TotalDPS"), dotDps = num(out, "TotalDot"), combinedDps = num(out, "CombinedDPS"),
		averageHit = num(src, "AverageHit"), usesPerSecond = num(src, "Speed") or num(out, "Speed"),
		critChance = num(src, "CritChance"), critMultiplier = num(src, "CritMultiplier"), hitChance = num(src, "HitChance"),
		projectiles = num(out, "ProjectileCount"), areaRadiusMetres = num(out, "AreaOfEffectRadiusMetres"),
		bleedDps = num(out, "BleedDPS"), igniteDps = num(out, "IgniteDPS"), poisonDps = num(out, "PoisonDPS"),
		manaCost = num(out, "ManaCost"), damageTypes = types, gains = damageGains(),
	}
	local defence = {
		life = num(out, "Life"), energyShield = num(out, "EnergyShield"), mana = num(out, "Mana"), ward = num(out, "Ward"),
		armour = num(out, "Armour"), evasion = num(out, "Evasion"),
		physicalReduction = num(out, "PhysicalDamageReduction"),
		meleeEvadeChance = num(out, "MeleeEvadeChance"), projectileEvadeChance = num(out, "ProjectileEvadeChance"),
		deflectChance = num(out, "DeflectChance"),
		blockChance = num(out, "EffectiveBlockChance"), spellBlockChance = num(out, "EffectiveSpellBlockChance"),
		fireResist = num(out, "FireResist"), coldResist = num(out, "ColdResist"),
		lightningResist = num(out, "LightningResist"), chaosResist = num(out, "ChaosResist"),
		stunThreshold = num(out, "StunThreshold"), ailmentThreshold = num(out, "AilmentThreshold"),
		lifeRegen = num(out, "LifeRegenRecovery"), lifeLeech = num(out, "LifeLeechGainRate"),
		energyShieldRecharge = num(out, "EnergyShieldRecharge"), manaRegen = num(out, "ManaRegenRecovery"),
		spirit = num(out, "Spirit"), spiritUnreserved = num(out, "SpiritUnreserved"),
		movementSpeed = num(out, "EffectiveMovementSpeedMod"),
	}
	local maxHits = {}
	for _, t in ipairs({ "Physical", "Fire", "Cold", "Lightning", "Chaos" }) do maxHits[t] = num(out, t .. "MaximumHitTaken") end
	defence.maxHits = maxHits
	local keystones, notables, ascendancy = {}, {}, {}
	for _, node in pairs(build.spec.allocNodes) do
		if node.ascendancyName and node.type ~= "AscendClassStart" then ascendancy[#ascendancy + 1] = node.dn
		elseif node.isKeystone then keystones[#keystones + 1] = node.dn
		elseif node.isNotable then notables[#notables + 1] = node.dn end
	end
	table.sort(keystones) table.sort(notables) table.sort(ascendancy)
	return {
		info = buildInfo(), items = equippedItems(), offence = offence, defence = defence,
		tree = { keystones = keystones, notables = notables, ascendancy = ascendancy },
		skills = commands.skills_detail().groups,
	}
end

local function lower(s) return string.lower(tostring(s or "")) end

local skillTypeNames
local function typeNames(list)
	if not skillTypeNames then
		skillTypeNames = {}
		for name, id in pairs(SkillType or {}) do skillTypeNames[id] = name end
	end
	local out = {}
	for _, id in ipairs(list or {}) do
		if type(id) == "number" and skillTypeNames[id] then out[#out + 1] = skillTypeNames[id] end
	end
	return out
end

-- A skill or support gem: what it does, its tags, what it can support, and whether it fits the main skill.
function commands.gem_info(req)
	local q = lower(req.name)
	if q == "" then error("give a gem name") end
	local exact, partial = nil, {}
	for id, g in pairs(data.gems) do
		if g.name and not (g.grantedEffect and g.grantedEffect.hidden) then
			local n = lower(g.name)
			if n == q then exact = g break end
			if n:find(q, 1, true) and #partial < 12 then partial[#partial + 1] = g.name end
		end
	end
	if not exact then
		table.sort(partial)
		return { found = false, suggestions = partial }
	end
	local ge = exact.grantedEffect or {}
	local fits, used = nil, false
	if build and build.skillsTab then
		local group = build.skillsTab.socketGroupList[build.mainSocketGroup]
		if ge.support and group and group.displaySkillList then
			fits = false
			for _, a in ipairs(group.displaySkillList) do
				if calcLib.canGrantedEffectSupportActiveSkill(ge, a) then fits = true break end
			end
		end
		for _, g in ipairs(build.skillsTab.socketGroupList) do
			for _, gem in ipairs(g.gemList or {}) do
				if gem.gemData == exact then used = true end
			end
		end
	end
	local fam = exact.gemFamily or ge.gemFamily
	return {
		found = true,
		name = exact.name, support = ge.support and true or false, gemType = exact.gemType, tags = exact.tagString,
		description = ge.description, family = type(fam) == "table" and table.concat(fam, ", ") or fam,
		tier = exact.Tier, maxLevel = exact.naturalMaxLevel,
		reqStr = exact.reqStr, reqDex = exact.reqDex, reqInt = exact.reqInt,
		requiresSkillTypes = typeNames(ge.requireSkillTypes), excludesSkillTypes = typeNames(ge.excludeSkillTypes),
		fitsMainSkill = fits, usedOnCharacter = used,
	}
end

-- Passive nodes whose name or stats contain a text, anywhere on the tree, with the points to reach them.
function commands.search_passives(req)
	requireBuild()
	local q = lower(req.query)
	if q == "" then error("give a text to search") end
	local spec = build.spec
	local found, count = {}, 0
	for _, node in pairs(spec.nodes) do
		local t = node.type
		if t ~= "ClassStart" and t ~= "AscendClassStart" and t ~= "Mastery" and node.modKey ~= nil
			and (not node.ascendancyName or node.ascendancyName == spec.curAscendClassName) then
			local text = lower(node.dn) .. "\n" .. lower(table.concat(node.sd or {}, "\n"))
			if text:find(q, 1, true) then
				count = count + 1
				local info = nodeInfo(node)
				info.allocated = node.alloc and true or false
				info.ascendancy = node.ascendancyName and true or false
				if not node.alloc and node.path and #node.path > 0 then
					info.cost = #node.path
					info.pathIds = {}
					for _, p in ipairs(node.path) do info.pathIds[#info.pathIds + 1] = p.id end
				end
				found[#found + 1] = info
			end
		end
	end
	-- Allocated first (what the player has), then the closest.
	table.sort(found, function(a, b)
		if a.allocated ~= b.allocated then return a.allocated end
		return (a.cost or 999) < (b.cost or 999)
	end)
	local limit = tonumber(req.limit) or 20
	local out = {}
	for i = 1, math.min(limit, #found) do out[i] = found[i] end
	return { total = count, nodes = out }
end

-- Unique items whose name or lines contain a text (PoB's unique database), with the text to compare them.
function commands.search_uniques(req)
	local q = lower(req.query)
	if q == "" then error("give a text to search") end
	local slotType = req.itemType and lower(req.itemType) or nil
	local found, count = {}, 0
	for itemType, list in pairs(data.uniques or {}) do
		if not slotType or lower(itemType):find(slotType, 1, true) then
			for _, raw in pairs(list) do
				if lower(raw):find(q, 1, true) then
					count = count + 1
					if #found < (tonumber(req.limit) or 8) then
						local text = "Rarity: Unique\n" .. raw
						local ok, item = pcall(newItem, text)
						if ok and item and item.name then
							local lines = {}
							for _, l in ipairs(item.explicitModLines or {}) do
								if l.line and l.line ~= "" then lines[#lines + 1] = l.line end
							end
							found[#found + 1] = {
								name = item.title or item.name, base = item.baseName, itemType = itemType,
								levelRequirement = item.requirements and item.requirements.level or nil,
								lines = lines, text = text,
							}
						end
					end
				end
			end
		end
	end
	return { total = count, uniques = found }
end

-- Gain from allocating a single passive node (by node id).
function commands.compare_node(req)
	requireBuild()
	local node = build.spec.nodes[tonumber(req.nodeId)]
	if not node then error("unknown node " .. tostring(req.nodeId)) end
	local calcFunc, baseOutput = build.calcsTab:GetMiscCalculator()
	local newOutput = calcFunc({ addNodes = { [node] = true } })
	local before = pickStats(baseOutput)
	local after = pickStats(newOutput)
	return { node = { id = node.id, name = node.dn }, before = before, after = after, diff = diff(before, after) }
end

---------------------------------------------------------------------------
-- Main loop
---------------------------------------------------------------------------
local function respond(payload)
	realStdout:write(RESPONSE_PREFIX, json.encode(payload), "\n")
	realStdout:flush()
end

respond({ id = 0, ok = true, result = { ready = true } })

for line in io.lines() do
	if line ~= "" then
		local okDecode, req = pcall(json.decode, line)
		if not okDecode or type(req) ~= "table" then
			respond({ id = nil, ok = false, error = "invalid JSON request" })
		elseif req.cmd == "quit" then
			respond({ id = req.id, ok = true, result = {} })
			break
		else
			local handler = commands[req.cmd]
			if not handler then
				respond({ id = req.id, ok = false, error = "unknown command: " .. tostring(req.cmd) })
			else
				local ok, result = xpcall(handler, debug.traceback, req)
				if ok then
					respond({ id = req.id, ok = true, result = result })
				else
					respond({ id = req.id, ok = false, error = tostring(result) })
				end
			end
		end
	end
end
