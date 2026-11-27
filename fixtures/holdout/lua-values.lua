-- Owned verification fixture. Observable values include effects and tuple widths.
local events = ""
local function tick(marker, result)
  events = events .. marker
  return result
end
local probe = setmetatable({}, {
  __index = function(_, key) return tick(key, 11) end,
  __add = function() return tick("a", 17) end,
  __concat = function() return tick("c", "joined") end,
})
local indexed = probe.i
local added = probe + 3
local combined = probe .. "end"
local fetched = ({ chosen = 2 + 3, effect = tick("t", false) }).chosen
print("metamethod", indexed, added, combined, fetched, events)

local stringNumber = "4" + 2
local different = "4" ~= 4
print("dynamic", type(stringNumber), string.format("%.0f", stringNumber), different, ({a=false}).a)

local numericType = math.type or type
local positive = 0.0
local negative = -1.0 / math.huge
local signedProduct = negative * (2 + 5)
print("zero", 1/positive == math.huge, 1/negative == -math.huge,
      1/signedProduct == -math.huge)
local wide = (9007199254740991.0 + 1.0) - 9007199254740991.0
print("numbers", numericType(2 * 3), numericType(2.0 * 3), wide == 1,
      0.5 + 0.25 == 0.75)

events = ""
local a = false and tick("A", true)
local b = true or tick("B", false)
local c = nil or tick("C", 0)
local d = 0 and tick("D", "")
local e = "" or tick("E", false)
if false and tick("F", true) then tick("X", false) end
print("logical", a, b, c, d == "", e == "", events)

local calls = 0
local function many()
  calls = calls + 1
  return 7, nil, 9
end
local function width(...) return select("#", ...) end
local function prefix() return false and many(), many() end
local x, y = many()
local _, _, last = prefix()
local full = width(many())
local parenthesized = width((many()))
local conditional = width(true and many())
local skipped = width(false and many())
print("tuple", x, y == nil, last == nil, full, parenthesized, conditional, skipped, calls)
