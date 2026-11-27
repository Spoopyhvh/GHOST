local greeting = "GhostLua fixture"
local function makeCounter(start)
  local n = start
  return function(step)
    n = n + step
    return n, greeting
  end
end

local function sum(limit)
  local value = 0
  for i = 1, limit do
    if i % 2 == 0 then value = value + i end
  end
  return value
end

local counter = makeCounter(2)
local tableValue = { label = greeting, 7, 13, enabled = true }
return counter(sum(tableValue[1]))
