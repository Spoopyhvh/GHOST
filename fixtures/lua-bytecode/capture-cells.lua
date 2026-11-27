local function make(seed)
  local cell = seed
  local function set(value)
    cell = value
  end
  local function get()
    return cell
  end
  local function inherit()
    return function()
      return cell
    end
  end
  local first
  do
    local other = -1
    first = function() return other end
  end
  do
    local other = -2
    local second = function() return other end
    return set, get, inherit, first, second
  end
end
return make
