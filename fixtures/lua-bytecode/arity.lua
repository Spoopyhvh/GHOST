local function pair(base, ...)
  local first, second = ...
  return base + first, second
end

local function pass(...)
  return pair(...)
end

local a, b = pair(7, 4, 2)
local t = {a, b, 4}
local c, d = pass(3, 8, 9)
local value, missing = pair(9, 2)
return a, b, t[3], c, d, value, missing
