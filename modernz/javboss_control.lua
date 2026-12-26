local mp = require "mp"
local utils = require "mp.utils"
local options = require "mp.options"

local input_ok, input = pcall(require, "mp.input")

local opts = {
    duplicate_window = 2,
}
options.read_options(opts, "javboss_control")

local highlights = {}
local native_chapters = {}
local highlight_path = nil
local highlight_raw = nil
local review_index = 1
local review_transition = false
local pending_last_highlight = false
local pending_first_highlight = false
local clip_a = nil
local clip_b = nil
local clip_request_sequence = 0

-- Delay a canvas single click until MPV's double-click interval has expired.
-- Forced OSC/sidebar sections keep owning their buttons; dragging is ignored.
local canvas_click_timer = nil
local canvas_down = nil
local canvas_suppressed_until = 0

local function cancel_canvas_click()
    if canvas_click_timer then canvas_click_timer:kill(); canvas_click_timer = nil end
    canvas_down = nil
end

local function canvas_position()
    local x, y = mp.get_mouse_pos()
    local w, h = mp.get_osd_size()
    local scale = mp.get_property_number("display-hidpi-scale", 1) or 1
    local sidebar = mp.get_property_number("user-data/javboss/playlist-sidebar-width", 0) or 0
    if not x or not y or not w or not h or w <= 0 or h <= 0 then return nil end
    if x < 0 or x >= w - sidebar or y < 0 or y >= h - 96 * scale then return nil end
    return x, y, scale
end

local function canvas_click(event)
    if event.canceled then canvas_down = nil; cancel_canvas_click(); return end
    if event.event == "down" then
        cancel_canvas_click()
        local x, y, scale = canvas_position()
        canvas_down = x and { x = x, y = y, scale = scale } or nil
    elseif event.event == "up" then
        local down = canvas_down
        canvas_down = nil
        local x, y = canvas_position()
        if not down or not x or mp.get_time() < canvas_suppressed_until then return end
        if (x - down.x)^2 + (y - down.y)^2 > (6 * down.scale)^2 then return end
        local delay = math.max(0, mp.get_property_number("input-doubleclick-time", 300) or 300) / 1000
        canvas_click_timer = mp.add_timeout(delay + 0.02, function()
            canvas_click_timer = nil
            if mp.get_property("path") then mp.commandv("cycle", "pause") end
        end)
    end
end

local function canvas_double_click()
    cancel_canvas_click()
    canvas_down = nil
    if not canvas_position() then return end
    canvas_suppressed_until = mp.get_time() + math.max(0.1, (mp.get_property_number("input-doubleclick-time", 300) or 300) / 1000)
    mp.commandv("cycle", "fullscreen")
end

mp.add_key_binding(nil, "canvas-click", canvas_click, { complex = true })
mp.add_key_binding(nil, "canvas-double-click", canvas_double_click)
mp.register_event("start-file", cancel_canvas_click)
mp.register_event("end-file", cancel_canvas_click)

local function osd(message, duration)
    mp.osd_message(message, duration or 2.5)
end

local function format_time(seconds)
    seconds = math.max(0, tonumber(seconds) or 0)
    local total = math.floor(seconds + 0.5)
    local hours = math.floor(total / 3600)
    local minutes = math.floor((total % 3600) / 60)
    local secs = total % 60
    if hours > 0 then
        return string.format("%02d:%02d:%02d", hours, minutes, secs)
    end
    return string.format("%02d:%02d", minutes, secs)
end

local function filename_time(seconds)
    seconds = math.max(0, tonumber(seconds) or 0)
    local total = math.floor(seconds + 0.5)
    return string.format(
        "%02dh%02dm%02ds",
        math.floor(total / 3600),
        math.floor((total % 3600) / 60),
        total % 60
    )
end

-- Only configured seek keys enter this controller. Highlights, clipping and the
-- mouse seekbar keep their original precision. Targets use a logical position,
-- never a keyframe-rounded time-pos, so repeated small steps cannot get stuck.
local held_seek = nil
local held_seek_timer = nil
local function cancel_held_seek()
    if held_seek_timer then held_seek_timer:kill(); held_seek_timer = nil end
    held_seek = nil
    mp.set_property_native("user-data/javboss/seek-preview", nil)
end

local function bounded_seek_target(at)
    local duration = mp.get_property_number("duration", nil)
    if duration and duration > 0 then at = math.min(at, math.max(0, duration - 0.05)) end
    return math.max(0, at)
end

local function seek_context_valid(state)
    return state.path == mp.get_property("path", nil) and state.entry == mp.get_property_number("playlist-pos", -1)
end

local function flush_held_seek()
    local state = held_seek
    if not state or not state.repeated or state.sent == state.target then return end
    if not seek_context_valid(state) then cancel_held_seek(); return end
    -- Wait while the current request is decoding/reading (including NAS reads).
    -- Repeats update just one target; there is no growing command queue.
    if mp.get_property_bool("seeking", false) then return end
    state.sent = state.target
    mp.commandv("no-osd", "seek", state.target, "absolute+keyframes")
end

local function adaptive_seek(event)
    local same_key = not held_seek or not held_seek.key or not event.key_name or held_seek.key == event.key_name
    if event.canceled then if same_key then cancel_held_seek() end; return end
    if event.event == "up" then
        local state = held_seek
        if not state or not same_key then return end
        if not seek_context_valid(state) then cancel_held_seek(); return end
        local target = state.target
        cancel_held_seek()
        -- A single tap issues exactly one precise seek on release. A long hold
        -- ends with exactly one precise correction, superseding coarse preview.
        mp.commandv("no-osd", "seek", target, "absolute+exact")
        return
    end
    local amount = tonumber(event.arg)
    if not amount or amount ~= amount or math.abs(amount) == math.huge or amount == 0 then return end
    local at = mp.get_property_number("time-pos", nil)
    if not at or not mp.get_property_bool("seekable", false) then return end
    if event.event == "press" then
        cancel_held_seek()
        mp.commandv("no-osd", "seek", bounded_seek_target(at + amount), "absolute+exact")
    elseif event.event == "down" then
        cancel_held_seek()
        held_seek = { target = bounded_seek_target(at + amount), amount = amount, key = event.key_name, repeated = false,
            path = mp.get_property("path", nil), entry = mp.get_property_number("playlist-pos", -1) }
        mp.set_property_native("user-data/javboss/seek-preview", { target = held_seek.target })
    elseif event.event == "repeat" and held_seek and same_key and held_seek.amount == amount then
        held_seek.target = bounded_seek_target(held_seek.target + amount)
        held_seek.repeated = true
        mp.set_property_native("user-data/javboss/seek-preview", { target = held_seek.target })
        if not held_seek_timer then
            flush_held_seek()
            held_seek_timer = mp.add_periodic_timer(0.125, flush_held_seek)
        end
    end
end

mp.add_key_binding(nil, "adaptive-seek", adaptive_seek, { complex = true })
mp.register_event("start-file", cancel_held_seek)
mp.register_event("end-file", cancel_held_seek)
mp.observe_property("focused", "bool", function(_, focused) if focused == false then cancel_held_seek() end end)
mp.observe_property("window-minimized", "bool", function(_, minimized) if minimized then cancel_held_seek() end end)

local function decoder_status()
    local requested = mp.get_property("hwdec", "no")
    local active = mp.get_property("hwdec-current", nil)
    local codec = mp.get_property("video-format", nil)
    local label
    if not codec then label = "无视频或等待视频加载"
    elseif not active then label = "解码器初始化中"
    elseif active == "no" then label = requested == "no" and "软件解码" or "软件解码（自动硬解未使用）"
    else label = "硬件解码 · " .. active end
    return { requested = requested, active = active, codec = codec, label = label }
end

local function publish_decoder_status()
    mp.set_property_native("user-data/javboss/decoder-status", decoder_status())
end

local function show_decoder_status()
    local status = decoder_status()
    osd("解码：" .. status.label .. "\n编码：" .. (status.codec or "未知") ..
        "\n设置：" .. (status.requested == "no" and "软件解码" or "自动硬解") ..
        "\n丢帧：" .. tostring(mp.get_property_number("frame-drop-count", 0)), 5)
end

for _, property in ipairs({"hwdec", "hwdec-current", "video-format"}) do
    mp.observe_property(property, "native", publish_decoder_status)
end

local function copy_chapter(chapter)
    return { time = tonumber(chapter.time) or 0, title = tostring(chapter.title or "") }
end

local function sort_highlights()
    table.sort(highlights, function(a, b)
        if a.time == b.time then return tostring(a.label or "") < tostring(b.label or "") end
        return a.time < b.time
    end)
end

local function publish_highlights()
    sort_highlights()
    local chapters = {}
    for _, chapter in ipairs(native_chapters) do
        chapters[#chapters + 1] = copy_chapter(chapter)
    end
    for index, item in ipairs(highlights) do
        local label = tostring(item.label or "")
        if label == "" then label = "亮点 " .. index end
        chapters[#chapters + 1] = { time = item.time, title = "★ " .. label }
    end
    table.sort(chapters, function(a, b) return a.time < b.time end)
    mp.set_property_native("chapter-list", chapters)
    mp.set_property_number("user-data/javboss/highlight-count", #highlights)
    mp.set_property_native("user-data/javboss/highlights", highlights)
end

local function save_highlights()
    if not highlight_path then return false end
    local file, err = io.open(highlight_path, "wb")
    if not file then
        mp.msg.error("open highlight file: " .. tostring(err))
        return false
    end
    local raw = utils.format_json({ version = 1, items = highlights })
    file:write(raw)
    file:write("\n")
    file:close()
    highlight_raw = raw .. "\n"
    return true
end

local function resolve_highlight_path()
    local screenshot_dir = mp.get_property("screenshot-directory")
    if not screenshot_dir or screenshot_dir == "" then return nil end
    local video_dir = select(1, utils.split_path(screenshot_dir:gsub("[\\/]$", "")))
    if not video_dir or video_dir == "" then return nil end
    return utils.join_path(video_dir, "highlights.json")
end

local function load_highlights()
    highlight_path = resolve_highlight_path()
    highlights = {}
    if highlight_path then
        local file = io.open(highlight_path, "rb")
        if file then
            highlight_raw = file:read("*a") or ""
            local parsed = utils.parse_json(highlight_raw)
            file:close()
            local items = type(parsed) == "table" and parsed.items or nil
            if type(items) == "table" then
                for _, item in ipairs(items) do
                    local time = tonumber(item.time)
                    if time and time >= 0 then
                        highlights[#highlights + 1] = {
                            time = time,
                            label = tostring(item.label or ""),
                        }
                    end
                end
            end
        end
    end
    publish_highlights()
end

local function review_options()
    return mp.get_property_native("user-data/javboss/highlight-playback", {}) or {}
end

local function current_playlist_point()
    if not review_options().enabled then return nil end
    local position = mp.get_property_number("playlist-pos", -1) or -1
    if position < 0 then return nil end
    local id = mp.get_property_native("playlist/" .. position .. "/id")
    if not id then return nil end
    return mp.get_property_native("user-data/javboss/playlist-highlights/" .. tostring(id))
end

local function wrap_notice(direction)
    osd(direction > 0 and "已回到第一个亮点" or "已跳到最后一个亮点")
end

-- Manual stepping wraps around both ends; automatic preview still stops at the end.
local function step_playlist_point(direction)
    local position = mp.get_property_number("playlist-pos", 0) or 0
    local count = mp.get_property_number("playlist-count", 1) or 1
    if count < 1 then return end
    local target = (position + direction) % count
    if target ~= position + direction then wrap_notice(direction) end
    review_transition = true
    mp.commandv("playlist-play-index", target)
end

local function seek_highlight(index)
    cancel_held_seek()
    local item = highlights[index]
    if not item then return end
    local point = current_playlist_point()
    if point then
        local points = mp.get_property_native("user-data/javboss/playlist-highlights", {}) or {}
        local current = mp.get_property_number("playlist-pos", -1) or -1
        for row, entry in ipairs(mp.get_property_native("playlist", {}) or {}) do
            local target = points[tostring(entry.id)]
            if target and target.video_id == point.video_id and target.time == item.time then
                if row - 1 ~= current then
                    review_transition = true
                    mp.commandv("playlist-play-index", row - 1)
                    return
                end
                break
            end
        end
    end
    review_index = index
    review_transition = true
    local lead = math.max(0, tonumber(review_options().lead_seconds) or 0)
    mp.commandv("seek", math.max(0, item.time - lead), "absolute+exact")
    osd(string.format("亮点 %d/%d · %s", index, #highlights, item.label or ""))
end

local function step_highlight(direction)
    if current_playlist_point() then step_playlist_point(direction) return end
    if #highlights == 0 then osd("当前视频没有亮点") return end
    local at = mp.get_property_number("time-pos", 0) or 0
    local lead = math.max(0, tonumber(review_options().lead_seconds) or 0)
    local target = nil
    if direction > 0 then
        for i, item in ipairs(highlights) do
            if item.time - lead > at + 0.25 then target = i break end
        end
    else
        for i = #highlights, 1, -1 do
            if math.max(0, highlights[i].time - lead) < at - 1 then target = i break end
        end
    end
    if target then seek_highlight(target) return end
    local position = mp.get_property_number("playlist-pos", 0) or 0
    local count = mp.get_property_number("playlist-count", 1) or 1
    if (direction > 0 and position + 1 < count) or (direction < 0 and position > 0) then
        pending_last_highlight = direction < 0
        mp.commandv(direction > 0 and "playlist-next" or "playlist-prev", "force")
    elseif count > 1 then
        pending_first_highlight = direction > 0
        pending_last_highlight = direction < 0
        wrap_notice(direction)
        mp.commandv("playlist-play-index", direction > 0 and 0 or count - 1)
    else
        seek_highlight(direction > 0 and 1 or #highlights)
        wrap_notice(direction)
    end
end

local function toggle_preview()
    local review = review_options()
    review.enabled = true
    review.preview_seconds = (tonumber(review.preview_seconds) or 0) > 0 and 0 or 30
    mp.set_property_native("user-data/javboss/highlight-playback", review)
    osd(review.preview_seconds > 0 and "亮点自动预览：每个亮点 30 秒" or "已关闭亮点自动预览，继续播放当前视频")
end

local function current_time()
    return mp.get_property_number("time-pos")
end

local function nearest_highlight(time)
    local best_index = nil
    local best_distance = math.huge
    for index, item in ipairs(highlights) do
        local distance = math.abs(item.time - time)
        if distance < best_distance then
            best_index = index
            best_distance = distance
        end
    end
    return best_index, best_distance
end

local function add_highlight()
    load_highlights()
    local time = current_time()
    if not time or not highlight_path then
        osd("当前视频无法保存亮点")
        return
    end
    local _, distance = nearest_highlight(time)
    if distance <= opts.duplicate_window then
        osd("这里已经有亮点")
        return
    end
    highlights[#highlights + 1] = { time = time, label = "亮点 " .. (#highlights + 1) }
    if save_highlights() then
        publish_highlights()
        osd("已添加亮点 " .. format_time(time))
    else
        table.remove(highlights)
        osd("保存亮点失败")
    end
end

local function delete_highlight(index)
    local item = highlights[index]
    if not item then return end
    local target_time = item.time
    load_highlights()
    index = nil
    for i, current in ipairs(highlights) do if current.time == target_time then index = i break end end
    if not index then osd("亮点已改变，请重试") return end
    table.remove(highlights, index)
    if save_highlights() then
        publish_highlights()
        osd("已删除亮点 " .. format_time(item.time))
    end
end

local function rename_highlight(index)
    if not input_ok or not highlights[index] then return end
    local item = highlights[index]
    input.get({
        prompt = "亮点名称:",
        default_text = tostring(item.label or ""),
        submit = function(value)
            value = tostring(value or ""):gsub("^%s+", ""):gsub("%s+$", "")
            if value == "" then return end
            local target_time = item.time
            load_highlights()
            local target = nil
            for _, current in ipairs(highlights) do if current.time == target_time then target = current break end end
            if not target then osd("亮点已改变，请重试") return end
            target.label = value
            if save_highlights() then publish_highlights() end
        end,
    })
end

local function choose_highlight(prompt, callback)
    if not input_ok then
        osd("当前 MPV 不支持亮点管理菜单")
        return
    end
    if #highlights == 0 then
        osd("暂无亮点")
        return
    end
    local items = {}
    for index, item in ipairs(highlights) do
        items[index] = format_time(item.time) .. "  " .. tostring(item.label or ("亮点 " .. index))
    end
    input.select({ prompt = prompt, items = items, submit = callback })
end

local function confirm_delete_highlight(index)
    index = tonumber(index)
    local target = index and highlights[index] or nil
    if not target then return end
    if not input_ok then
        delete_highlight(index)
        return
    end
    input.select({
        prompt = "确认删除 " .. format_time(target.time) .. "?",
        items = { "取消", "确认删除" },
        submit = function(confirm_index)
            if confirm_index == 2 then delete_highlight(index) end
        end,
    })
end

local function manage_highlights()
    if not input_ok then
        osd("当前 MPV 不支持亮点管理菜单")
        return
    end
    if #highlights == 0 then
        osd("暂无亮点，左键点击亮点按钮即可添加")
        return
    end
    local items = {}
    for index, item in ipairs(highlights) do
        items[#items + 1] = "跳转  " .. format_time(item.time) .. "  " .. tostring(item.label or ("亮点 " .. index))
    end
    items[#items + 1] = "重命名亮点…"
    items[#items + 1] = "删除亮点…"
    if #highlights > 1 then items[#items + 1] = "清空全部亮点…" end
    input.select({
        prompt = "亮点管理",
        items = items,
        submit = function(index)
            if index <= #highlights then
                mp.commandv("seek", highlights[index].time, "absolute+exact")
                return
            end
            local action = items[index]
            if action == "重命名亮点…" then
                choose_highlight("选择要重命名的亮点", rename_highlight)
            elseif action == "删除亮点…" then
                choose_highlight("选择要删除的亮点", function(delete_index)
                    confirm_delete_highlight(delete_index)
                end)
            elseif action == "清空全部亮点…" then
                input.select({
                    prompt = "确认清空全部亮点?",
                    items = { "取消", "确认清空" },
                    submit = function(confirm_index)
                        if confirm_index == 2 then
                            highlights = {}
                            if save_highlights() then
                                publish_highlights()
                                osd("已清空全部亮点")
                            end
                        end
                    end,
                })
            end
        end,
    })
end

local function clear_clip(show_message)
    clip_a = nil
    clip_b = nil
    mp.set_property("ab-loop-a", "no")
    mp.set_property("ab-loop-b", "no")
    mp.set_property("user-data/javboss/clip-a", "")
    mp.set_property("user-data/javboss/clip-b", "")
    if show_message then osd("已取消剪辑区间") end
end

local function publish_clip()
    mp.set_property("user-data/javboss/clip-a", clip_a and tostring(clip_a) or "")
    mp.set_property("user-data/javboss/clip-b", clip_b and tostring(clip_b) or "")
end

local function clip_supported()
    local path = mp.get_property("path", "")
    if path == "" or path:match("^[%a][%w+.-]*://") then return false end
    return utils.file_info(path) ~= nil
end

local function export_clip()
    if not clip_a or not clip_b or clip_b <= clip_a then
        osd("请先选择有效的剪辑区间")
        return
    end
    if not clip_supported() then
        osd("远程视频暂不支持剪辑")
        return
    end
    local source = mp.get_property("path")
    clip_request_sequence = clip_request_sequence + 1
    local payload = utils.format_json({
        request_id = tostring(os.time()) .. "-" .. tostring(clip_request_sequence),
        source = source,
        start_seconds = clip_a,
        end_seconds = clip_b,
    })
    mp.set_property("user-data/javboss/clip-request", payload)
    clear_clip(false)
    osd("剪辑任务已提交到 JavBoss，可关闭播放器", 5)
end

local function clip_menu()
    if not input_ok or not clip_a or not clip_b then
        osd("请先设置剪辑开始点和结束点")
        return
    end
    input.select({
        prompt = "剪辑区间 " .. format_time(clip_a) .. " - " .. format_time(clip_b),
        items = { "快速无损导出", "循环预览", "重新选择", "取消选择" },
        submit = function(index)
            if index == 1 then
                export_clip()
            elseif index == 2 then
                mp.set_property_number("ab-loop-a", clip_a)
                mp.set_property_number("ab-loop-b", clip_b)
                mp.commandv("seek", clip_a, "absolute+exact")
                mp.set_property_bool("pause", false)
            elseif index == 3 then
                clear_clip(false)
                local time = current_time()
                if time then
                    clip_a = time
                    mp.set_property_number("ab-loop-a", clip_a)
                    publish_clip()
                    osd("剪辑开始点 " .. format_time(clip_a))
                end
            elseif index == 4 then
                clear_clip(true)
            end
        end,
    })
end

local function has_track(track_type)
    for _, track in ipairs(mp.get_property_native("track-list", {}) or {}) do
        if track.type == track_type then return true end
    end
    return false
end

local function speed_menu()
    if not input_ok then return end
    local values = { 0.5, 0.75, 1, 1.25, 1.5, 2 }
    local items = {}
    local current = mp.get_property_number("speed", 1) or 1
    for index, value in ipairs(values) do
        local label = string.format("%gx", value)
        if math.abs(current - value) < 0.001 then label = "✓ " .. label end
        items[index] = label
    end
    input.select({
        prompt = "播放速度",
        items = items,
        submit = function(index)
            local value = values[index]
            if value then mp.set_property_number("speed", value) end
        end,
    })
end

local function more_menu()
    if not input_ok then
        osd("当前 MPV 不支持更多菜单")
        return
    end
    local items = {}
    local actions = {}
    local function add(label, action)
        items[#items + 1] = label
        actions[#actions + 1] = action
    end

    if has_track("audio") then
        add("音轨…", function() mp.commandv("script-binding", "select/select-aid") end)
    end
    local speed = mp.get_property_number("speed", 1) or 1
    add(string.format("倍速… (%gx)", speed), speed_menu)
    add("解码：" .. decoder_status().label, show_decoder_status)
    local ontop = mp.get_property_native("ontop", false)
    add(ontop and "取消窗口置顶" or "窗口置顶", function()
        mp.set_property_bool("ontop", not mp.get_property_native("ontop", false))
    end)
    add("媒体信息", function() mp.commandv("script-binding", "stats/display-page-1-toggle") end)
    if #highlights > 0 then
        add("上一个亮点", function() step_highlight(-1) end)
        add("下一个亮点", function() step_highlight(1) end)
        add((tonumber(review_options().preview_seconds) or 0) > 0 and "关闭亮点自动预览" or "开启亮点自动预览（30 秒）", toggle_preview)
    end

    local selected_action
    input.select({
        prompt = "更多",
        items = items,
        keep_open = true,
        closed = function()
            -- MPV unregisters this input handler after closed returns. Wait
            -- until cleanup finishes before opening the subtitle/speed menu.
            if selected_action then mp.add_timeout(0, selected_action) end
        end,
        submit = function(index)
            selected_action = actions[index]
            input.terminate()
        end,
    })
end

local function clip_click()
    cancel_held_seek()
    if not clip_supported() then
        osd("远程视频暂不支持剪辑")
        return
    end
    local time = current_time()
    if not time then return end
    if not clip_a or clip_b then
        clear_clip(false)
        clip_a = time
        mp.set_property_number("ab-loop-a", clip_a)
        publish_clip()
        osd("剪辑开始点 " .. format_time(clip_a))
        return
    end
    clip_b = time
    if clip_b < clip_a then clip_a, clip_b = clip_b, clip_a end
    mp.set_property_number("ab-loop-a", clip_a)
    mp.set_property_number("ab-loop-b", clip_b)
    publish_clip()
    osd("剪辑结束点 " .. format_time(clip_b))
    clip_menu()
end

mp.register_script_message("add-highlight", add_highlight)
mp.register_script_message("seek-highlight", function(index) seek_highlight(tonumber(index)) end)
mp.register_script_message("previous-highlight", function() step_highlight(-1) end)
mp.register_script_message("next-highlight", function() step_highlight(1) end)
mp.register_script_message("toggle-highlight-preview", toggle_preview)
mp.register_script_message("manage-highlights", manage_highlights)
mp.register_script_message("rename-highlight", function(index) rename_highlight(tonumber(index)) end)
mp.register_script_message("confirm-delete-highlight", confirm_delete_highlight)
mp.register_script_message("clear-highlights", function()
    highlights = {}
    if save_highlights() then
        publish_highlights()
        osd("已清空全部亮点")
    end
end)
mp.register_script_message("clip-click", clip_click)
mp.register_script_message("clip-menu", clip_menu)
mp.register_script_message("export-clip", export_clip)
mp.register_script_message("clear-clip", function() clear_clip(true) end)
mp.register_script_message("more-menu", more_menu)

mp.register_event("file-loaded", function()
    local chapters = mp.get_property_native("chapter-list", {}) or {}
    native_chapters = {}
    for _, chapter in ipairs(chapters) do
        if not tostring(chapter.title or ""):match("^★ ") then
            native_chapters[#native_chapters + 1] = copy_chapter(chapter)
        end
    end
    clear_clip(false)
    load_highlights()
    local review = review_options()
    if review.enabled and #highlights > 0 then
        local point = current_playlist_point()
        local start = mp.get_property_number("time-pos", 0) or 0
        local lead = math.max(0, tonumber(review.lead_seconds) or 0)
        review_index = 1
        for i, item in ipairs(highlights) do
            if math.max(0, item.time - lead) <= start + 0.5 then review_index = i end
        end
        if point then
            review_index = tonumber(point.number) or 1
        elseif pending_last_highlight then
            seek_highlight(#highlights)
        elseif pending_first_highlight then
            seek_highlight(1)
        end
    end
    pending_last_highlight = false
    pending_first_highlight = false
end)

-- Observe media time: pausing and NAS buffering do not consume preview duration.
mp.observe_property("time-pos", "number", function(_, at)
    local review = review_options()
    local seconds = tonumber(review.preview_seconds) or 0
    if not at or review_transition or not review.enabled or seconds <= 0 or mp.get_property_bool("pause", false) then return end
    local point = current_playlist_point()
    local item = point or highlights[review_index]
    local duration = mp.get_property_number("duration", math.huge) or math.huge
    if item and at >= math.min(item.time + seconds, duration - 0.2) then
        if not point and review_index < #highlights then
            seek_highlight(review_index + 1)
        elseif (mp.get_property_number("playlist-pos", 0) or 0) + 1 < (mp.get_property_number("playlist-count", 1) or 1) then
            review_transition = true
            mp.commandv("playlist-next", "force")
        else
            mp.set_property_bool("pause", true)
            osd("亮点预览已结束")
        end
    end
end)

mp.register_event("playback-restart", function() review_transition = false end)

-- Web edits are reflected in an already-open MPV without reopening the video.
mp.add_periodic_timer(2, function()
    if not highlight_path then return end
    local file = io.open(highlight_path, "rb")
    if not file then return end
    local raw = file:read("*a") or ""
    file:close()
    if raw ~= highlight_raw and utils.parse_json(raw) then load_highlights() end
end)

mp.register_event("end-file", function()
    highlights = {}
    native_chapters = {}
    highlight_path = nil
    highlight_raw = nil
    clear_clip(false)
    mp.set_property_number("user-data/javboss/highlight-count", 0)
    mp.set_property_native("user-data/javboss/highlights", {})
end)
