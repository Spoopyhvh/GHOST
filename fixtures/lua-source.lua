-- Self-authored closure, dispatch and pure expression corpus.
local greeting = "Gho" .. "st"
local field = ({letter = "L" .. "ua"}).letter
local function make_counter(seed)
    local count = seed
    local function tick(delta)
        count = count + delta
        return count
    end
    return tick
end

local function dispatch(state)
    local total = (2 + 3) * 4
    total = total
    if false and error("unreachable") then
        total = 9999
    end
    while true do
        if state == 1 then
            total = total + 3
        elseif state == 2 then
            total = total - 3
        elseif state == 3 then
            total = total * 2
        elseif state == 4 then
            total = total * 4
        end
        break
    end
    repeat
        local done = true
        total = total + 1
    until done
    return total
end

local step = make_counter(2 + 5)
return greeting .. " " .. field, step(3), step(4), dispatch(1), dispatch(2), dispatch(3), dispatch(4)
