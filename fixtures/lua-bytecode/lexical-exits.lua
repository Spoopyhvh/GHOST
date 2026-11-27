local function split(seed, ...)
  local first, second
  do
    local current = seed
    first = function(value) current = value; return current end
  end
  do
    local current = ...
    second = function() return current end
  end
  return first, second
end

local function enumerate(low, high, step)
  local out = {}
  for ordinal = low, high, step do
    out[ordinal] = function() return ordinal end
  end
  return out
end

local function pack(seed, ...)
  local function get() return seed end
  return get, ...
end

local function nest(anchor)
  return function()
    return function() return anchor end
  end
end

local function pair(...)
  local one, two = ...
  return one, two
end

return split, enumerate, pack, nest, pair
