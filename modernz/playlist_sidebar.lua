local mp = require "mp"
local options = require "mp.options"
local utils = require "mp.utils"

local opts = {
    enabled = true,
    width = 320,
    min_width = 240,
    max_width_ratio = 0.58,
    resize_handle_width = 10,
    header_height = 58,
    footer_height = 34,
    control_bar_height = 96,
    row_height = 35,
    show_covers = true,
    cover_preview = true,
    dock_sidebar = true,
    preview_width = 240,
    min_preview_width = 180,
    font_size = 18,
    font = "auto",
    scroll_rows = 1,
    smooth_scroll = true,
    scrollbar_width = 6,
    tooltip_font_size = 16,
    tooltip_max_width = 560,
    auto_hide_single = true,
    hide_fullscreen = true,
    state_file = "",
    title = "播放列表",
}

options.read_options(opts, "playlist_sidebar")

local function resolve_font()
    if opts.font and opts.font ~= "" and opts.font ~= "auto" then
        return opts.font
    end
    local platform = mp.get_property("platform") or ""
    if platform == "windows" then
        return "Microsoft YaHei UI"
    elseif platform == "darwin" then
        return "PingFang SC"
    end
    return "Noto Sans CJK SC"
end

local sidebar_font = resolve_font():gsub("[\\{}]", "")

local section = "javboss-playlist-sidebar"
local width_property = "user-data/javboss/playlist-sidebar-width"
local overlay = mp.create_osd_overlay("ass-events")
local measure_overlay = mp.create_osd_overlay("ass-events")
measure_overlay.hidden = true
measure_overlay.compute_bounds = true
-- visible_start is the row the list settles on; scroll_pos follows it
-- fractionally so wheel steps glide instead of jumping.
local visible_start = 1
local scroll_pos = 1
local animating = false
local visible_rows = 0
local row_height = opts.row_height
local last_playlist_pos = -1
local render_pending = false
local sidebar_visible = false
local sidebar_collapsed = false
local current_width = opts.width
local pane_left = 0
local window_width = 0
local window_height = 0
local panel_bottom = 0
local scale_x = 1
local scale_y = 1
local dragging = false
local click_armed = false
local footer_armed = false
local handle_hovered = false
local handle_mouse_y = nil
local scroll_dragging = false
local scroll_grab = 0
local scrollbar_hovered = false
local footer_hovered = false
local controls_pinned = false
local explicitly_opened = false
local rows_dirty = true
local rows, groups, entry_rows = {}, {}, {}
local playlist_snapshot, points_snapshot, visuals, titles_snapshot = {}, {}, {}, {}
local images, collapsed_groups, bitmap_ids = {}, {}, {}
local next_bitmap_ids = {}
local generation = ""
local request_serial = 0
local last_cover_request = ""
local hit_rows = {}
local enhanced = false
local content_bottom = 0
local thumbnail_overlay_id = 42
local last_active_group = nil
local preview_open = opts.cover_preview
local preview_width = 0
local list_right = 0
local preview_hover_id = nil
local hover_row_index = nil
local refresh_hover = false
local base_margin_right = mp.get_property_number("video-margin-ratio-right", 0) or 0
local dock_serial, dock_signature = 0, ""
local dock_waiting = false
local width_cache, width_cache_size, wrap_cache = {}, 0, {}
local request_render
local render

local function request_window_dock(preferred)
    if dragging then return end -- Commit a dragged width on release, not mid-gesture.
    local w, h = mp.get_osd_size()
    if not w or not h or w < 1 or h < 1 then return end
    if not opts.dock_sidebar then preferred = 0 end
    local fullscreen = mp.get_property_native("fullscreen", false)
    local maximized = mp.get_property_native("window-maximized", false)
    local hidpi = mp.get_property_native("hidpi-window-scale", false)
    local signature = table.concat({w,h,preferred,tostring(fullscreen),tostring(maximized),tostring(hidpi)}, ":")
    if signature == dock_signature then return end
    dock_signature, dock_serial = signature, dock_serial+1
    dock_waiting = true
    local serial = dock_serial
    mp.add_timeout(0.75, function()
        if dock_serial == serial then dock_waiting=false; request_render() end
    end)
    mp.set_property_native("user-data/javboss/window-dock-request", {serial=dock_serial,
        width=w,height=h,preferred=preferred,fullscreen=fullscreen,maximized=maximized,hidpi=hidpi})
end

local function set_video_margin(ratio)
    if opts.dock_sidebar and dock_waiting then
        local layout = mp.get_property_native("user-data/javboss/window-dock-layout", {}) or {}
        local w = select(1, mp.get_osd_size()) or 0
        local acknowledged = layout.serial == dock_serial
        local arrived = type(layout.window_width) == "number" and math.abs(layout.window_width-w) <= 1
        if not arrived or (not acknowledged and not layout.expanded) then return end
    end
    local margin = math.min(0.95, base_margin_right + ratio)
    if math.abs((mp.get_property_number("video-margin-ratio-right", 0) or 0)-margin) > 0.0001 then
        mp.set_property_number("video-margin-ratio-right", margin)
    end
end

local function clear_bitmaps()
    for id in pairs(bitmap_ids) do mp.commandv("overlay-remove", id) end
    bitmap_ids, next_bitmap_ids = {}, {}
end

local function finish_bitmaps()
    -- Replace changed IDs in place and remove only slots no longer visible.
    -- Clearing all IDs between renders lets MPV present an empty cover frame.
    for id in pairs(bitmap_ids) do
        if not next_bitmap_ids[id] then mp.commandv("overlay-remove", id) end
    end
    bitmap_ids = next_bitmap_ids
end

local function clamp(value, minimum, maximum)
    return math.max(minimum, math.min(maximum, value))
end

local function get_mouse_position()
    local x, y = mp.get_mouse_pos()
    return x and math.floor(x / scale_x), y and math.floor(y / scale_y)
end

local function ass_escape(value)
    local text = tostring(value or "")
    text = text:gsub("\\", "\\\\")
    text = text:gsub("{", "\\{")
    text = text:gsub("}", "\\}")
    text = text:gsub("[\r\n]+", " ")
    return text
end

local function load_state()
    if not opts.state_file or opts.state_file == "" then return end
    local file = io.open(opts.state_file, "r")
    if not file then return end
    local content = file:read("*a")
    file:close()
    local state = utils.parse_json(content or "")
    if type(state) ~= "table" then return end
    local width = tonumber(state.width)
    if width and width >= 1 then
        current_width = math.max(opts.min_width, math.floor(width))
    end
    if type(state.hidden) == "boolean" then
        sidebar_collapsed = state.hidden
    end
end

local function save_state()
    if not opts.state_file or opts.state_file == "" then return end
    local content = utils.format_json({width = current_width, hidden = sidebar_collapsed})
    local file = io.open(opts.state_file, "w")
    if not file then return end
    file:write(content or "{}")
    file:close()
end

local function raw_entry_label(entry)
    local label = titles_snapshot[tostring(entry.id)] or entry.title
    if not label or label == "" then
        label = entry.filename or ""
        if not label:find("://", 1, true) then
            local _, filename = utils.split_path(label)
            if filename and filename ~= "" then
                label = filename
            end
        end
    end
    return (tostring(label):gsub("[\r\n]+", " "))
end

local function entry_label(entry)
    return ass_escape(raw_entry_label(entry))
end

local function format_time(seconds)
    local total = math.floor(math.max(0, tonumber(seconds) or 0))
    if total >= 3600 then return string.format("%d:%02d:%02d", math.floor(total / 3600), math.floor(total % 3600 / 60), total % 60) end
    return string.format("%d:%02d", math.floor(total / 60), total % 60)
end

local function estimate_width(text, size)
    local width = 0
    for char in text:gmatch("[%z\1-\127\194-\244][\128-\191]*") do
        width = width + (#char == 1 and size * 0.56 or size)
    end
    return width
end

local function text_width(text, size)
    local key = size .. "\0" .. text
    local cached = width_cache[key]
    if cached then return cached end
    measure_overlay.res_x = math.max(1, window_width)
    measure_overlay.res_y = math.max(1, window_height)
    measure_overlay.data = string.format("{\\an7\\pos(0,0)\\bord0\\shad0\\fs%d\\b0\\fsp0\\fn%s}%s",
        size, sidebar_font, ass_escape(text))
    local bounds = measure_overlay:update()
    local width
    if type(bounds) == "table" and bounds.x0 and bounds.x1 then
        width = bounds.x1 - bounds.x0
    else
        width = estimate_width(text, size)
    end
    if width_cache_size > 4000 then
        width_cache, width_cache_size, wrap_cache = {}, 0, {}
    end
    width_cache[key] = width
    width_cache_size = width_cache_size + 1
    return width
end

-- Greedy line breaking with a binary search per line keeps the number of
-- libass measurements logarithmic in the title length.
local function wrap_text(text, size, max_width, max_lines)
    local key = table.concat({text, size, max_width, max_lines}, "\0")
    if wrap_cache[key] then return wrap_cache[key] end
    local chars = {}
    for char in text:gmatch("[%z\1-\127\194-\244][\128-\191]*") do chars[#chars + 1] = char end
    local lines, start = {}, 1
    local function fits(first, last, suffix)
        return text_width(table.concat(chars, "", first, last) .. (suffix or ""), size) <= max_width
    end
    while start <= #chars and #lines < max_lines do
        while start <= #chars and chars[start] == " " do start = start + 1 end
        if start > #chars then break end
        if fits(start, #chars) then
            lines[#lines + 1] = table.concat(chars, "", start, #chars)
            break
        end
        local suffix = #lines == max_lines - 1 and "…" or nil
        local low, high = start, #chars - 1
        while low < high do
            local middle = math.floor((low + high + 1) / 2)
            if fits(start, middle, suffix) then low = middle else high = middle - 1 end
        end
        lines[#lines + 1] = table.concat(chars, "", start, low) .. (suffix or "")
        start = low + 1
    end
    wrap_cache[key] = lines
    return lines
end

local function publish_width(value)
    local current = mp.get_property_number(width_property, 0) or 0
    if math.abs(current - value) > 0.5 then
        mp.set_property_number(width_property, value)
    end
end

local function pin_controls(value)
    if controls_pinned == value then return end
    controls_pinned = value
    mp.commandv("script-message-to", "modernz", "osc-visibility", value and "always" or "auto", "yes")
end

local function hide_sidebar()
    clear_bitmaps()
    mp.set_property_number("user-data/javboss/playlist-cover-count", 0)
    mp.set_property_number("user-data/javboss/playlist-preview-index", -1)
    mp.set_property_native("user-data/javboss/playlist-preview-visible", false)
    last_cover_request = ""
    if sidebar_visible then
        overlay:remove()
        mp.disable_key_bindings(section)
        mp.set_mouse_area(0, 0, 0, 0, section)
        sidebar_visible = false
    end
    handle_hovered = false
    handle_mouse_y = nil
    preview_hover_id = nil
    hover_row_index = nil
    scroll_dragging = false
    scrollbar_hovered = false
    footer_hovered = false
    footer_armed = false
    publish_width(0)
    request_window_dock(0)
    local layout = mp.get_property_native("user-data/javboss/window-dock-layout", {}) or {}
    local w = select(1, mp.get_osd_size()) or 0
    local owned = opts.dock_sidebar and layout.expanded and type(layout.extra_width) == "number"
        and type(layout.window_width) == "number" and math.abs(layout.window_width-w) <= 3
    set_video_margin(owned and w > 0 and layout.extra_width/w or 0)
    pin_controls(false)
end

-- Visual rows never change the native playlist. Only consecutive points from
-- the same video/file share a header, so reordered queues retain their order.
local function refresh_rows()
    playlist_snapshot = mp.get_property_native("playlist", {}) or {}
    points_snapshot = mp.get_property_native("user-data/javboss/playlist-highlights", {}) or {}
    visuals = mp.get_property_native("user-data/javboss/playlist-visuals", {}) or {}
    titles_snapshot = mp.get_property_native("user-data/javboss/playlist-titles", {}) or {}
    local next_generation = tostring(visuals.generation or "")
    if next_generation ~= generation then
        clear_bitmaps()
        generation = next_generation
        images, collapsed_groups = {}, {}
        last_cover_request, request_serial = "", 0
        visible_start, scroll_pos, last_playlist_pos = 1, 1, -1
        last_active_group = nil
        preview_hover_id = nil
        hover_row_index = nil
    end
    enhanced = generation ~= "" and type(visuals.entries) == "table"
    rows, groups, entry_rows = {}, {}, {}
    local index = 1
    local point_playlist = next(points_snapshot) ~= nil
    while index <= #playlist_snapshot do
        local entry = playlist_snapshot[index]
        local point = points_snapshot[tostring(entry.id)]
        local visual = (visuals.entries or {})[tostring(entry.id)] or {}
        if enhanced and point then
            local last = index
            while last < #playlist_snapshot do
                local candidate = playlist_snapshot[last + 1]
                local next_point = points_snapshot[tostring(candidate.id)]
                local next_visual = visuals.entries[tostring(candidate.id)] or {}
                if not next_point or next_point.video_id ~= point.video_id or next_visual.key ~= visual.key then break end
                last = last + 1
            end
            local group = {key=tostring(entry.id), first=index, last=last, cover=visual.key,
                title=visual.title or point.video_title or entry_label(entry), number=#groups+1}
            groups[#groups+1] = group
            local header = {kind="group", index=index, height=64, group=group}
            rows[#rows+1] = header
            group.row = #rows
            for item = index, last do
                entry_rows[item] = group.row
                if not collapsed_groups[group.key] then
                    rows[#rows+1] = {kind="point", index=item, height=32, group=group}
                    entry_rows[item] = #rows
                end
            end
            index = last + 1
        else
            rows[#rows+1] = {kind="video", index=index,
                height=enhanced and opts.show_covers and 64 or (point_playlist and math.max(56, opts.row_height) or opts.row_height),
                cover=visual.key, title=visual.title}
            entry_rows[index] = #rows
            index = index + 1
        end
    end
    rows_dirty = false
end

local function playlist_position(playlist)
    local property_pos = mp.get_property_number("playlist-pos", -1) or -1
    if property_pos >= 0 then
        return property_pos + 1
    end
    for index, entry in ipairs(playlist) do
        if entry.playing or entry.current then
            return index
        end
    end
    return 1
end

local function panel_width(window_width, height)
    local maximum = math.max(1, math.floor(window_width * opts.max_width_ratio))
    local desired_preview = preview_open and enhanced and opts.show_covers and height >= 400 and opts.preview_width or 0
    request_window_dock((current_width+desired_preview)*scale_x)
    local layout = mp.get_property_native("user-data/javboss/window-dock-layout", {}) or {}
    if opts.dock_sidebar and layout.expanded and type(layout.window_width) == "number"
        and math.abs(layout.window_width-window_width*scale_x) <= 3 then
        maximum = math.max(1, window_width-160)
    end
    preview_width = 0
    if preview_open and enhanced and opts.show_covers and height >= 400
        and maximum >= opts.min_width + opts.min_preview_width then
        preview_width = math.min(opts.preview_width, maximum - opts.min_width)
    end
    return math.max(1, math.min(current_width, maximum - preview_width))
end

local function update_interaction_area(width, height, expanded)
    local pixel_width = math.floor(width * scale_x + 0.5)
    local pixel_bottom = math.floor(panel_bottom * scale_y + 0.5)
    if expanded then
        mp.set_mouse_area(0, 0, pixel_width, pixel_bottom, section)
    else
        local left = math.max(0, pane_left - math.floor(opts.resize_handle_width / 2))
        mp.set_mouse_area(math.floor(left * scale_x), 0, pixel_width, pixel_bottom, section)
    end
end

local function interaction_expanded()
    return dragging or handle_hovered or scroll_dragging
end

local function append_rect(parts, x1, y1, x2, y2, color, alpha, clip)
    parts[#parts + 1] = string.format(
        "{\\an7\\pos(0,0)%s\\bord0\\shad0\\1c&H%s&\\1a&H%s&\\p1}m %d %d l %d %d %d %d %d %d{\\p0}",
        clip or "",
        color,
        alpha,
        math.floor(x1 + 0.5),
        math.floor(y1 + 0.5),
        math.floor(x2 + 0.5),
        math.floor(y1 + 0.5),
        math.floor(x2 + 0.5),
        math.floor(y2 + 0.5),
        math.floor(x1 + 0.5),
        math.floor(y2 + 0.5)
    )
end

local function list_available()
    return content_bottom - opts.header_height
end

-- The last row the list may start at while still filling the viewport.
local function max_start_row()
    local available = list_available()
    local start, height = math.max(1, #rows), 0
    for index = #rows, 1, -1 do
        if height + rows[index].height > available then break end
        height = height + rows[index].height
        start = index
    end
    return start
end

local function ensure_current_visible(target, available)
    visible_start = clamp(visible_start, 1, math.max(1, #rows))
    if target < visible_start then visible_start = target end
    local height = 0
    for index = visible_start, target do height = height + rows[index].height end
    while visible_start < target and height > available do
        height = height - rows[visible_start].height
        visible_start = visible_start + 1
    end
    visible_start = math.min(visible_start, max_start_row())
end

-- Index of the last row that fits entirely when the list rests at visible_start.
local function last_settled_row()
    local available, height, last = list_available(), 0, visible_start - 1
    for index = visible_start, #rows do
        if height + rows[index].height > available then break end
        height = height + rows[index].height
        last = index
    end
    return last
end

local function current_in_view(current)
    local row = entry_rows[current]
    return row == nil or (row >= visible_start and row <= last_settled_row())
end

local function scrollbar_geometry()
    local max_start = max_start_row()
    if max_start <= 1 then return nil end
    local track_top, track_bottom = opts.header_height + 4, content_bottom - 4
    local track_height = track_bottom - track_top
    if track_height < 8 then return nil end
    local total = 0
    for _, row in ipairs(rows) do total = total + row.height end
    local thumb_height = clamp(math.floor(track_height * list_available() / math.max(1, total)),
        math.min(24, track_height), track_height)
    local ratio = clamp((scroll_pos - 1) / math.max(1, max_start - 1), 0, 1)
    local right = list_right - 3
    return {left=right-opts.scrollbar_width, right=right, top=track_top, bottom=track_bottom,
        height=track_height, thumb_top=track_top+(track_height-thumb_height)*ratio,
        thumb_height=thumb_height, max_start=max_start, total=total}
end

local function over_scrollbar(bar, x, y)
    return bar ~= nil and x ~= nil and y ~= nil
        and x >= bar.left - 5 and x <= list_right
        and y >= bar.top - 4 and y <= bar.bottom + 4
end

local function in_footer(x, y)
    return x ~= nil and y ~= nil and x >= pane_left and x <= window_width
        and y >= content_bottom and y <= panel_bottom
end

local function step_animation()
    animating = false
    refresh_hover = true
    local delta = visible_start - scroll_pos
    if math.abs(delta) < 0.02 then
        scroll_pos = visible_start
    else
        scroll_pos = scroll_pos + delta * 0.35
        animating = true
        mp.add_timeout(1 / 60, step_animation)
    end
    render()
end

local function animate_to_target()
    if not opts.smooth_scroll or not sidebar_visible then
        scroll_pos = visible_start
        return false
    end
    if not animating and scroll_pos ~= visible_start then
        animating = true
        mp.add_timeout(1 / 60, step_animation)
    end
    return animating
end

local function draw_cover(parts, key, x, y, slot, requests, box_width, box_height, clip, allow_bitmap)
    box_width, box_height = box_width or 48, box_height or 48
    append_rect(parts, x, y, x+box_width, y+box_height, "30343D", "00", clip)
    local cover = key and images[key]
    if cover and opts.show_covers then
        -- Bitmaps cannot be clipped, so rows sliding past the list edge keep
        -- only their placeholder until they are fully inside again.
        if allow_bitmap == false then return end
        -- ASS IDs are a separate namespace; do not reuse thumbfast's bitmap ID.
        local id = slot - 1
        if id >= thumbnail_overlay_id then id = id + 1 end
        if id <= 63 then
            local fit = math.min(box_width / cover.width, box_height / cover.height)
            local draw_width, draw_height = cover.width * fit, cover.height * fit
            local bitmap = {name="overlay-add", id=id,
                x=math.floor((x+(box_width-draw_width)/2)*scale_x+0.5),
                y=math.floor((y+(box_height-draw_height)/2)*scale_y+0.5), file=cover.path,
                offset=0, fmt="bgra", w=cover.width, h=cover.height, stride=cover.width*4,
                dw=math.max(1,math.floor(draw_width*scale_x+0.5)), dh=math.max(1,math.floor(draw_height*scale_y+0.5))}
            local signature = table.concat({cover.path,bitmap.x,bitmap.y,bitmap.w,bitmap.h,bitmap.dw,bitmap.dh}, "\0")
            if bitmap_ids[id] == signature then next_bitmap_ids[id] = signature; return end
            local ok, _, err = pcall(mp.command_native, bitmap)
            if ok and not err then next_bitmap_ids[id] = signature; return end
            images[key] = false
        end
    elseif key and images[key] == nil then
        requests[#requests+1] = key
    end
    parts[#parts+1] = string.format("{\\an5\\pos(%d,%d)%s\\bord0\\shad0\\fs%d\\fn%s\\1c&H9297A2&}%s",
        math.floor(x+box_width/2), math.floor(y+box_height/2), clip or "", box_width > 100 and 16 or 10, sidebar_font,
        images[key] == false and "无封面" or "封面")
end

local function update_preview_hover()
    local x, y = get_mouse_position()
    if not x or not y or x < pane_left or x > window_width or y > panel_bottom then
        preview_hover_id = nil
        hover_row_index = nil
    elseif x < list_right and y >= opts.header_height then
        local found = nil
        for _, hit in ipairs(hit_rows) do
            if y >= hit.top and y < hit.bottom then
                found = hit
                break
            end
        end
        if found then
            preview_hover_id = playlist_snapshot[found.row.index].id
            hover_row_index = found.row_index
        else
            hover_row_index = nil
        end
    elseif x < list_right then
        hover_row_index = nil
    end
end

local function preview_title_lines(title, units)
    local lines, line, used = {}, "", 0
    for char in tostring(title):gmatch("[%z\1-\127\194-\244][\128-\191]*") do
        if char == "\n" or char == "\r" then char = " " end
        local cost = #char > 1 and 1 or 0.55
        if used + cost > units then
            if #lines == 1 then return {lines[1], line .. "…"} end
            lines[#lines+1], line, used = line, "", 0
        end
        line, used = line .. char, used + cost
    end
    lines[#lines+1] = line
    return lines
end

local function draw_preview(parts, index, current, slot, requests)
    local entry = playlist_snapshot[index]
    local visual = (visuals.entries or {})[tostring(entry.id)] or {}
    local point = points_snapshot[tostring(entry.id)]
    local title = visual.title or (point and point.video_title) or entry.title or entry.filename or ""
    append_rect(parts, list_right, opts.header_height, window_width, content_bottom, "11141A", "00")
    append_rect(parts, list_right, opts.header_height, list_right+1, content_bottom, "424650", "00")
    local x, y = list_right+14, opts.header_height+36
    local box_width = preview_width-28
    local box_height = math.min(360, math.max(48, content_bottom-y-88))
    parts[#parts+1] = string.format("{\\an7\\pos(%d,%d)\\bord0\\shad0\\fs12\\fn%s\\1c&H9297A2&}%s",
        x, opts.header_height+12, sidebar_font, index == current and "正在播放" or "封面预览 · 点击列表播放")
    if visual.key and images[visual.key] == nil then table.insert(requests, 1, visual.key) end
    draw_cover(parts, visual.key, x, y, slot, requests, box_width, box_height)
    for line, text in ipairs(preview_title_lines(title, math.max(4, math.floor(box_width / 16)-1))) do
        parts[#parts+1] = string.format("{\\an7\\pos(%d,%d)\\clip(%d,%d,%d,%d)\\bord0\\shad0\\fs16\\fn%s\\1c&HFFFFFF&}%s",
            x, y+box_height+12+(line-1)*21, x, y+box_height, window_width-10, content_bottom, sidebar_font, ass_escape(text))
    end
    local subtitle = point and string.format("★ %s · %s", format_time(point.time), point.label or "亮点") or string.format("视频 %d / %d", index, #playlist_snapshot)
    parts[#parts+1] = string.format("{\\an7\\pos(%d,%d)\\clip(%d,%d,%d,%d)\\bord0\\shad0\\fs12\\fn%s\\1c&HF0A34A&}%s",
        x, y+box_height+59, x, y+box_height, window_width-10, content_bottom, sidebar_font, ass_escape(subtitle))
end

local function build_tooltip(parts, label, row_center, height)
    local size = opts.tooltip_font_size
    local pad_x, pad_y = 12, 8
    local max_width = math.min(opts.tooltip_max_width, pane_left - 24) - pad_x * 2
    if max_width < 120 then return end
    local lines = wrap_text(label, size, max_width, 4)
    if #lines == 0 then return end
    local text_w = 0
    for _, line in ipairs(lines) do text_w = math.max(text_w, text_width(line, size)) end
    local line_height = math.floor(size * 1.45 + 0.5)
    local box_w = math.ceil(text_w) + pad_x * 2
    local box_h = #lines * line_height + pad_y * 2
    local x2 = pane_left - 10
    local x1 = x2 - box_w
    local y1 = clamp(math.floor(row_center - box_h / 2), 4, math.max(4, height - box_h - 4))
    append_rect(parts, x1, y1, x2, y1 + box_h, "17191F", "10")
    append_rect(parts, x2 - 3, y1, x2, y1 + box_h, "F0A34A", "00")
    for index, line in ipairs(lines) do
        parts[#parts + 1] = string.format("{\\an7\\pos(%d,%d)\\bord0\\shad0\\fs%d\\b0\\fsp0\\fn%s\\1c&HF2F3F5&}%s",
            x1 + pad_x, y1 + pad_y + (index - 1) * line_height, size, sidebar_font, ass_escape(line))
    end
end

local function request_covers(keys)
    local unique, seen = {}, {}
    for _, key in ipairs(keys) do
        if not seen[key] and #unique < 63 then unique[#unique+1] = key; seen[key] = true end
    end
    local signature = generation .. ":" .. table.concat(unique, ",")
    if #unique == 0 or signature == last_cover_request then return end
    last_cover_request = signature
    request_serial = request_serial + 1
    mp.set_property_native("user-data/javboss/playlist-cover-request",
        {generation=generation, serial=request_serial, keys=unique})
end

-- Positions rows for the current scroll offset. Hover is resolved against
-- this layout before drawing, so a row that slides under a still mouse is
-- highlighted in the same frame.
local function layout_rows()
    local list_top = opts.header_height
    local first_row = clamp(math.floor(scroll_pos), 1, math.max(1, #rows))
    local settled = scroll_pos == math.floor(scroll_pos)
    local top = list_top - (scroll_pos - first_row) * (rows[first_row] and rows[first_row].height or 0)
    hit_rows, visible_rows = {}, 0
    for row_index = first_row, #rows do
        local row = rows[row_index]
        if top >= content_bottom then break end
        if settled and top + row.height > content_bottom then break end
        local y = math.floor(top + 0.5)
        local hit = {top=math.max(y, list_top), bottom=math.min(y + row.height, content_bottom),
            row=row, row_index=row_index, y=y}
        hit.fully_visible = y >= list_top and y + row.height <= content_bottom
        if hit.fully_visible then visible_rows = visible_rows + 1 end
        hit_rows[#hit_rows+1] = hit
        top = top + row.height
    end
end

local function draw_rows(parts, requests, current, count)
    local playlist, points = playlist_snapshot, points_snapshot
    layout_rows()
    if refresh_hover then update_preview_hover(); refresh_hover = false end
    local cover_slot = 0
    local tooltip = nil
    for _, hit in ipairs(hit_rows) do
        local row, row_index, y = hit.row, hit.row_index, hit.y
        local clip_top, clip_bottom, fully_visible = hit.top, hit.bottom, hit.fully_visible
        local row_clip = string.format("\\clip(%d,%d,%d,%d)", pane_left, clip_top, list_right, clip_bottom)
        local index = row.index
        local entry = playlist[index]
        local point = points[tostring(entry.id)]
        local text_y = y + math.floor(row.height / 2)
        local is_current = index == current or (row.kind == "group" and current >= row.group.first and current <= row.group.last)
        local is_hovered = row_index == hover_row_index
        if is_current then
            append_rect(parts, pane_left + 8, y + 2, list_right - 8, y + row.height - 2, is_hovered and "5A4027" or "49331E", "00", row_clip)
            append_rect(parts, pane_left + 8, y + 2, pane_left + 12, y + row.height - 2, "F0A34A", "00", row_clip)
        elseif is_hovered then
            append_rect(parts, pane_left + 8, y + 2, list_right - 8, y + row.height - 2, "383029", "00", row_clip)
        elseif row_index % 2 == 0 then
            append_rect(parts, pane_left + 8, y + 2, list_right - 8, y + row.height - 2, "20232A", "30", row_clip)
        end
        local hover_text, hover_size, hover_space
        if row.kind == "group" or (enhanced and opts.show_covers and row.kind == "video") then
            local group = row.group
            local text_left = pane_left + 18
            if opts.show_covers then
                cover_slot = cover_slot + 1
                draw_cover(parts, group and group.cover or row.cover, pane_left+18, y+8, cover_slot, requests, nil, nil, row_clip, fully_visible)
                text_left = pane_left + 78
            end
            local title = group and group.title or row.title or entry.title or entry.filename or ""
            parts[#parts+1] = string.format("{\\an4\\pos(%d,%d)\\clip(%d,%d,%d,%d)\\bord0\\shad0\\fs16\\b%d\\fn%s\\1c&H%s&}%s",
                text_left, y+23, text_left, clip_top, list_right-42, clip_bottom,
                is_current and 1 or 0, sidebar_font, is_current and "FFFFFF" or "CDD0D7", ass_escape(title))
            hover_text, hover_size, hover_space = tostring(title), 16, list_right - 42 - text_left
            local subtitle = group and string.format("%d 个亮点", group.last-group.first+1) or string.format("视频 %d / %d", index, count)
            parts[#parts+1] = string.format("{\\an4\\pos(%d,%d)%s\\bord0\\shad0\\fs12\\fn%s\\1c&H9297A2&}%s", text_left, y+45, row_clip, sidebar_font, subtitle)
            if group then
                parts[#parts+1] = string.format("{\\an5\\pos(%d,%d)%s\\bord0\\shad0\\fs18\\fn%s\\1c&HCDD0D7&}%s", list_right-25, text_y, row_clip, sidebar_font, collapsed_groups[group.key] and "▸" or "▾")
            end
        elseif row.kind == "point" then
            local label = tostring(point.label or "")
            if label == "" then label = "亮点 " .. tostring(point.number or "") end
            parts[#parts+1] = string.format("{\\an4\\pos(%d,%d)\\clip(%d,%d,%d,%d)\\bord0\\shad0\\fs14\\fn%s\\1c&H%s&}%s %s · %s",
                pane_left+30, text_y, pane_left+18, clip_top, list_right-14, clip_bottom, sidebar_font,
                is_current and "F0A34A" or "CDD0D7", is_current and "▶" or "★", format_time(point.time), ass_escape(label))
            hover_text = string.format("%s · %s", format_time(point.time), label)
            hover_size, hover_space = 14, list_right - 14 - (pane_left + 30) - 20
        else
            parts[#parts + 1] = string.format(
                "{\\an4\\pos(%d,%d)%s\\bord0\\shad0\\fs15\\b0\\fsp0\\fn%s\\1c&H%s&}%02d",
                pane_left + 18,
                point and (y + 17) or text_y,
                row_clip,
                sidebar_font,
                is_current and "F0A34A" or "858A94",
                index
            )
            parts[#parts + 1] = string.format(
                "{\\an4\\pos(%d,%d)\\clip(%d,%d,%d,%d)\\bord0\\shad0\\fs%d\\b%d\\fsp0\\fn%s\\1c&H%s&}%s",
                pane_left + 52,
                point and (y + 17) or text_y,
                pane_left + 14,
                clip_top,
                list_right - 12,
                clip_bottom,
                point and 16 or opts.font_size,
                is_current and 1 or 0,
                sidebar_font,
                (is_current or is_hovered) and "FFFFFF" or "CDD0D7",
                point and ass_escape(point.video_title) or entry_label(entry)
            )
            hover_text = point and tostring(point.video_title or "") or raw_entry_label(entry)
            hover_size, hover_space = point and 16 or opts.font_size, list_right - 12 - (pane_left + 52)
            if point then
                local label = tostring(point.label or "")
                if label == "" then label = "亮点 " .. tostring(point.number or "") end
                parts[#parts + 1] = string.format(
                    "{\\an4\\pos(%d,%d)\\clip(%d,%d,%d,%d)\\bord0\\shad0\\fs13\\fn%s\\1c&HF0A34A&}★ %s · %s",
                    pane_left + 52, y + 39, pane_left + 14, clip_top, list_right - 12, clip_bottom,
                    sidebar_font, format_time(point.time), ass_escape(label))
            end
        end
        if is_hovered and hover_text then
            tooltip = {text=hover_text, size=hover_size, space=hover_space, center=text_y}
        end
    end
    return cover_slot, tooltip
end

local function draw_chrome(parts, bar, current, count, width, pane_width, tooltip)
    if bar then
        local bar_active = scroll_dragging or scrollbar_hovered
        append_rect(parts, bar.left, bar.top, bar.right, bar.bottom, "2A2D35", bar_active and "20" or "60")
        append_rect(parts, bar.left, bar.thumb_top, bar.right, bar.thumb_top + bar.thumb_height,
            bar_active and "C4C8D0" or "6B7080", "00")
        local current_row = entry_rows[current]
        if current_row then
            local offset = 0
            for index = 1, current_row - 1 do offset = offset + rows[index].height end
            local marker_y = bar.top + bar.height * (offset + rows[current_row].height / 2) / bar.total
            append_rect(parts, bar.left - 2, marker_y - 1.5, bar.right + 2, marker_y + 1.5, "F0A34A", "00")
        end
    end

    local locate_available = not current_in_view(current)
    append_rect(parts, pane_left, panel_bottom - opts.footer_height, width, panel_bottom,
        (locate_available and footer_hovered) and "2A2E37" or "111319", "10")
    local handle_active = dragging or handle_hovered
    append_rect(
        parts,
        pane_left,
        0,
        pane_left + (handle_active and 4 or 2),
        panel_bottom,
        handle_active and "F0A34A" or "555A65",
        "00"
    )
    if handle_active then
        local handle_y = clamp(handle_mouse_y or math.floor(panel_bottom / 2), 24, panel_bottom - 24)
        append_rect(parts, pane_left - 13, handle_y - 20, pane_left + 15, handle_y + 20, "272A32", "00")
        parts[#parts + 1] = string.format(
            "{\\an5\\pos(%d,%d)\\bord0\\shad0\\fs23\\b1\\fn%s\\1c&HF0A34A&}↔",
            pane_left + 1,
            handle_y,
            sidebar_font
        )
    end
    local footer_text = "拖动左边缘调宽 · 右上角 × 或列表按钮收起 · 点击播放"
    if preview_open and enhanced and opts.show_covers and preview_width == 0 then
        footer_text = "加宽窗口可显示大封面 · 点击列表播放"
    end
    if bar and rows[visible_start] then
        -- While browsing, show which entries are on screen; once the playing
        -- entry scrolls away, the footer becomes a button back to it.
        local last_row = rows[math.max(visible_start, last_settled_row())]
        local last_index = last_row.kind == "group" and collapsed_groups[last_row.group.key] and last_row.group.last or last_row.index
        footer_text = string.format("%d–%d / %d", rows[visible_start].index, last_index, count)
        if locate_available then
            footer_text = footer_text .. string.format(" · {\\1c&H%s&}%s 回到第 %d 个",
                footer_hovered and "FFFFFF" or "F0A34A", entry_rows[current] < visible_start and "↑" or "↓", current)
        else
            footer_text = footer_text .. " · 拖动左边缘调宽"
        end
    end
    parts[#parts + 1] = string.format(
        "{\\an5\\pos(%d,%d)\\clip(%d,%d,%d,%d)\\bord0\\shad0\\fs14\\b0\\fsp0\\fn%s\\1c&H9297A2&}%s",
        pane_left + math.floor(pane_width / 2),
        panel_bottom - math.floor(opts.footer_height / 2),
        pane_left + 6,
        panel_bottom - opts.footer_height,
        width - 6,
        panel_bottom,
        sidebar_font,
        footer_text
    )

    if tooltip and preview_width == 0 and not animating and not dragging and not scroll_dragging
        and tooltip.space > 0 and text_width(tooltip.text, tooltip.size) > tooltip.space then
        build_tooltip(parts, tooltip.text, tooltip.center, window_height)
    end

end

local function draw_header(parts, width, pane_width, point_playlist, current, count)
    append_rect(parts, pane_left, 0, width, panel_bottom, "17191F", "08")
    append_rect(parts, pane_left, opts.header_height - 1, width, opts.header_height, "424650", "00")
    parts[#parts + 1] = string.format(
        "{\\an4\\pos(%d,%d)\\bord0\\shad0\\fs22\\b1\\fsp0\\fn%s\\1c&HFFFFFF&}%s",
        pane_left + 18,
        math.floor(opts.header_height / 2),
        sidebar_font,
        ass_escape(pane_width < 300 and "列表" or (point_playlist and "亮点播放列表" or opts.title))
    )
    parts[#parts + 1] = string.format(
        "{\\an6\\pos(%d,%d)\\bord0\\shad0\\fs12\\b0\\fsp0\\fn%s\\1c&HAAAEB8&}%d / %d",
        width - (enhanced and opts.show_covers and 110 or 54),
        math.floor(opts.header_height / 2),
        sidebar_font,
        current,
        count
    )
    if enhanced and opts.show_covers then
        append_rect(parts, width-91, 15, width-43, 43, preview_width > 0 and "49331E" or "30343D", "00")
        parts[#parts+1] = string.format("{\\an5\\pos(%d,29)\\bord0\\shad0\\fs12\\fn%s\\1c&H%s&}封面",
            width-67, sidebar_font, preview_width > 0 and "F0A34A" or "CDD0D7")
    end
    parts[#parts + 1] = string.format(
        "{\\an5\\pos(%d,%d)\\bord0\\shad0\\fs24\\b0\\fn%s\\1c&HCDD0D7&}×",
        width - 22,
        math.floor(opts.header_height / 2),
        sidebar_font
    )

end

local function finish_covers(parts, requests, current, cover_slot)
    local playlist = playlist_snapshot
    local preview_index = current
    if preview_hover_id then
        for index, entry in ipairs(playlist) do
            if entry.id == preview_hover_id then preview_index = index; break end
        end
    end
    if preview_width > 0 then draw_preview(parts, preview_index, current, cover_slot+1, requests) end
    finish_bitmaps()
    mp.set_property_number("user-data/javboss/playlist-preview-index", preview_width > 0 and preview_index-1 or -1)
    mp.set_property_native("user-data/javboss/playlist-preview-visible", preview_width > 0)
    request_covers(requests)
    local cover_count = 0
    for _ in pairs(bitmap_ids) do cover_count = cover_count + 1 end
    mp.set_property_number("user-data/javboss/playlist-cover-count", cover_count)

end

render = function()
    render_pending = false
    if not opts.enabled or sidebar_collapsed then
        hide_sidebar()
        return
    end

    if rows_dirty then refresh_rows() end
    local playlist = playlist_snapshot
    local count = #playlist
    local points = points_snapshot
    local point_playlist = next(points) ~= nil
    row_height = point_playlist and math.max(56, opts.row_height) or opts.row_height
    local fullscreen = mp.get_property_native("fullscreen", false)
    local pixel_width, pixel_height = mp.get_osd_size()
    if not pixel_width or not pixel_height or pixel_width < 1 or pixel_height < 1
        or count == 0
        or (opts.auto_hide_single and count <= 1 and not point_playlist and not explicitly_opened)
        or (opts.hide_fullscreen and fullscreen and not explicitly_opened) then
        hide_sidebar()
        return
    end

    local dpi_scale = mp.get_property_number("display-hidpi-scale", 1)
    if not dpi_scale or dpi_scale ~= dpi_scale or dpi_scale <= 0 or dpi_scale == math.huge then
        dpi_scale = 1
    end
    -- ASS uses logical pixels; mpv mouse areas and the ModernZ width use render pixels.
    -- Derive each axis from the rounded canvas to keep fractional DPI scales aligned.
    local width = math.max(1, math.floor(pixel_width / dpi_scale + 0.5))
    local height = math.max(1, math.floor(pixel_height / dpi_scale + 0.5))
    local next_scale_x, next_scale_y = pixel_width / width, pixel_height / height
    if width ~= window_width or height ~= window_height or next_scale_x ~= scale_x or next_scale_y ~= scale_y then
        dragging = false
        scroll_dragging = false
        click_armed = false
        footer_armed = false
        handle_hovered = false
        handle_mouse_y = nil
    end
    scale_x, scale_y = next_scale_x, next_scale_y
    local list_width = panel_width(width, height)
    local pane_width = list_width + preview_width
    pane_left = width - pane_width
    list_right = width - preview_width
    window_width = width
    window_height = height
    panel_bottom = math.max(
        opts.header_height + opts.footer_height + (enhanced and 64 or row_height),
        height - opts.control_bar_height
    )
    content_bottom = panel_bottom - opts.footer_height
    local available = content_bottom - opts.header_height
    local current = playlist_position(playlist)
    if current ~= last_playlist_pos then
        preview_hover_id = nil
        local active_group = nil
        for _, group in ipairs(groups) do
            if current >= group.first and current <= group.last then
                active_group = group.key
                if active_group ~= last_active_group and collapsed_groups[group.key] then
                    collapsed_groups[group.key] = nil
                    refresh_rows()
                end
                break
            end
        end
        last_active_group = active_group
    end
    local resized = width ~= overlay.res_x or height ~= overlay.res_y
    if current ~= last_playlist_pos or resized or not sidebar_visible then
        ensure_current_visible(entry_rows[current] or 1, available)
        if resized or not sidebar_visible then scroll_pos = visible_start end
        last_playlist_pos = current
    else
        visible_start = clamp(visible_start, 1, max_start_row())
    end
    scroll_pos = clamp(scroll_pos, 1, max_start_row())
    if not scroll_dragging then animate_to_target() end

    local reserved_width = pane_width
    local dock_layout = mp.get_property_native("user-data/javboss/window-dock-layout", {}) or {}
    if opts.dock_sidebar and dock_layout.expanded and type(dock_layout.extra_width) == "number"
        and type(dock_layout.window_width) == "number" and math.abs(dock_layout.window_width-width*scale_x) <= 3 then
        reserved_width = math.max(reserved_width, dock_layout.extra_width/scale_x)
    end
    publish_width(reserved_width * scale_x)
    set_video_margin(opts.dock_sidebar and reserved_width/width or 0)
    pin_controls(true)

    next_bitmap_ids = {}
    local parts, requests = {}, {}
    draw_header(parts, width, pane_width, point_playlist, current, count)
    local bar = scrollbar_geometry()
    local cover_slot, tooltip = draw_rows(parts, requests, current, count)
    finish_covers(parts, requests, current, cover_slot)
    draw_chrome(parts, bar, current, count, width, pane_width, tooltip)

    overlay.res_x = width
    overlay.res_y = height
    overlay.z = 80
    -- Each positioned element must be its own ASS event. In one event libass
    -- only honors a single position, which collapses the labels and rows.
    overlay.data = table.concat(parts, "\n")
    overlay:update()
    update_interaction_area(width, panel_bottom, interaction_expanded())
    mp.enable_key_bindings(section, "allow-hide-cursor")
    sidebar_visible = true
end

request_render = function()
    if render_pending then
        return
    end
    render_pending = true
    mp.add_timeout(0.01, render)
end

local function scroll(direction)
    if not sidebar_visible then
        return
    end
    visible_start = clamp(visible_start + direction * math.max(1, opts.scroll_rows), 1, max_start_row())
    refresh_hover = true
    if not animate_to_target() then request_render() end
end

-- Centre the playing entry in the list.
local function locate_current()
    if rows_dirty then refresh_rows() end
    local target = entry_rows[playlist_position(playlist_snapshot)]
    if not target then return end
    local start, height = target, rows[target].height
    while start > 1 and height + rows[start - 1].height <= list_available() / 2 + rows[target].height / 2 do
        start = start - 1
        height = height + rows[start].height
    end
    visible_start = clamp(start, 1, max_start_row())
    refresh_hover = true
    if not animate_to_target() then request_render() end
end

local function scroll_to_mouse(mouse_y)
    local bar = scrollbar_geometry()
    if not bar or not mouse_y then return end
    local travel = math.max(1, bar.height - bar.thumb_height)
    local ratio = clamp((mouse_y - scroll_grab - bar.top) / travel, 0, 1)
    local target = clamp(math.floor(1 + ratio * (bar.max_start - 1) + 0.5), 1, bar.max_start)
    if target ~= visible_start or scroll_pos ~= target then
        visible_start, scroll_pos = target, target
        request_render()
    end
end

local function toggle_cover_preview()
    preview_open = not preview_open
    preview_hover_id = nil
    request_render()
end

-- Only the user's own toggle is remembered; other scripts (the highlight
-- sidebar) hide or show the list temporarily.
local function hide_sidebar_by_user(persist)
    sidebar_collapsed = true
    if persist then save_state() end
    hide_sidebar()
end

local function play_clicked_row()
    if not sidebar_visible then
        return
    end
    -- Ignore a click on a stale frame while MPV is replacing/reordering entries.
    if rows_dirty then request_render(); return end
    local mouse_x, mouse_y = get_mouse_position()
    if not mouse_y or not mouse_x or mouse_x < pane_left or mouse_x > window_width then
        return
    end
    if mouse_y < opts.header_height then
        if mouse_x and mouse_x >= window_width - 48 then
            hide_sidebar_by_user(true)
        elseif enhanced and opts.show_covers and mouse_x >= window_width - 94 then
            toggle_cover_preview()
        end
        return
    end
    if mouse_x >= list_right then return end -- The preview never starts playback.
    for _, hit in ipairs(hit_rows) do
        if mouse_y >= hit.top and mouse_y < hit.bottom then
            local row = hit.row
            preview_hover_id = playlist_snapshot[row.index].id
            if row.kind == "group" then
                if mouse_x >= list_right - 44 then
                    collapsed_groups[row.group.key] = not collapsed_groups[row.group.key]
                    rows_dirty = true
                    request_render()
                    return
                end
                collapsed_groups[row.group.key] = nil
                rows_dirty = true
                request_render()
            end
            local index = row.index
            mp.commandv("playlist-play-index", index - 1)
            return
        end
    end
end

local function show_sidebar(persist)
    sidebar_collapsed = false
    explicitly_opened = true
    if persist then save_state() end
    mp.commandv("script-message-to", "javboss_highlight_sidebar", "hide")
    request_render()
end

local function toggle_sidebar()
    if sidebar_visible and not sidebar_collapsed then
        hide_sidebar_by_user(true)
    else
        show_sidebar(true)
    end
end

local function reveal_and_locate()
    if not sidebar_visible then
        -- The list re-centres on the playing entry as it opens.
        show_sidebar(true)
        return
    end
    locate_current()
end

local function begin_click()
    if not sidebar_visible then
        return
    end
    local mouse_x, mouse_y = get_mouse_position()
    click_armed = false
    footer_armed = false
    if mouse_x and math.abs(mouse_x - pane_left) <= opts.resize_handle_width then
        dragging = true
        handle_hovered = true
        handle_mouse_y = mouse_y
        update_interaction_area(window_width, window_height, true)
        request_render()
        return
    end
    if not mouse_x or mouse_x < pane_left then
        return
    end
    local bar = scrollbar_geometry()
    if over_scrollbar(bar, mouse_x, mouse_y) then
        scroll_dragging = true
        if mouse_y >= bar.thumb_top and mouse_y <= bar.thumb_top + bar.thumb_height then
            scroll_grab = mouse_y - bar.thumb_top
        else
            scroll_grab = bar.thumb_height / 2
        end
        update_interaction_area(window_width, window_height, true)
        scroll_to_mouse(mouse_y)
        request_render()
        return
    end
    if in_footer(mouse_x, mouse_y) then
        footer_armed = true
        return
    end
    click_armed = true
end

local function end_click()
    if dragging then
        dragging = false
        click_armed = false
        save_state()
        request_render()
        return
    end
    if scroll_dragging then
        scroll_dragging = false
        update_interaction_area(window_width, window_height, interaction_expanded())
        request_render()
        return
    end
    if footer_armed then
        footer_armed = false
        if not current_in_view(playlist_position(playlist_snapshot)) then locate_current() end
        return
    end
    if click_armed then
        click_armed = false
        play_clicked_row()
    end
end

local function resize_from_mouse()
    if not dragging then
        return
    end
    local mouse_x = select(1, get_mouse_position())
    if not mouse_x or window_width <= 0 then
        return
    end
    local maximum = math.max(1, math.floor(window_width * opts.max_width_ratio))
    local minimum = math.min(opts.min_width, maximum)
    maximum = math.max(1, maximum - preview_width)
    minimum = math.min(minimum, maximum)
    local next_width = clamp(window_width - preview_width - mouse_x, minimum, maximum)
    if math.abs(next_width - current_width) >= 1 then
        current_width = next_width
        request_render()
    end
end

local function cancel_drag()
    local was_active = dragging or handle_hovered or scroll_dragging or preview_hover_id ~= nil
        or hover_row_index ~= nil or scrollbar_hovered or footer_hovered
    if dragging then save_state() end
    preview_hover_id = nil
    hover_row_index = nil
    handle_hovered = false
    handle_mouse_y = nil
    scrollbar_hovered = false
    footer_hovered = false
    dragging = false
    scroll_dragging = false
    click_armed = false
    footer_armed = false
    update_interaction_area(window_width, window_height, false)
    if was_active then
        request_render()
    end
end

local function handle_mouse_move()
    local mouse_x, mouse_y = get_mouse_position()
    if dragging then
        handle_mouse_y = mouse_y
        resize_from_mouse()
        return
    end
    if scroll_dragging then
        scroll_to_mouse(mouse_y)
        return
    end
    local hover_changed = false
    if not rows_dirty then
        local previous_id, previous_row = preview_hover_id, hover_row_index
        update_preview_hover()
        hover_changed = previous_row ~= hover_row_index or (preview_width > 0 and previous_id ~= preview_hover_id)
    end
    local bar_hovered = over_scrollbar(scrollbar_geometry(), mouse_x, mouse_y)
    local footer_now = in_footer(mouse_x, mouse_y)
    local hovered = mouse_x ~= nil and math.abs(mouse_x - pane_left) <= opts.resize_handle_width
    local changed = hovered ~= handle_hovered
    local moved = hovered and mouse_y and (not handle_mouse_y or math.abs(mouse_y - handle_mouse_y) >= 2)
    if changed or moved or hover_changed or bar_hovered ~= scrollbar_hovered or footer_now ~= footer_hovered then
        handle_hovered = hovered
        handle_mouse_y = hovered and mouse_y or nil
        scrollbar_hovered = bar_hovered
        footer_hovered = footer_now
        if changed then
            update_interaction_area(window_width, window_height, interaction_expanded())
        end
        request_render()
    end
end

-- save-position-on-quit does not persist progress when mpv advances or jumps
-- between playlist entries. Save while the old file is still loaded so the
-- regular resume-playback option can restore it when that entry is opened again.
local function save_position_before_unload()
    if not mp.get_property_native("options/save-position-on-quit", false) then
        return
    end
    if mp.get_property_native("eof-reached", false) then
        return
    end
    if not mp.get_property("path") then
        return
    end
    mp.commandv("write-watch-later-config")
end

load_state()

mp.set_key_bindings({
    {"mbtn_left", end_click, begin_click},
    {"mouse_move", handle_mouse_move},
    {"mouse_leave", cancel_drag},
    {"wheel_up", function() scroll(-1) end},
    {"wheel_down", function() scroll(1) end},
}, section, "force")
mp.disable_key_bindings(section)

for _, property in ipairs({"playlist-pos", "fullscreen", "window-maximized", "osd-dimensions", "display-hidpi-scale", "display-names", "user-data/javboss/window-dock-layout"}) do
    mp.observe_property(property, "native", request_render)
end
-- The playlist is observed without a value: converting every entry on each
-- append made loading N entries cost O(N^2). Rows are rebuilt once per render.
mp.observe_property("playlist", "none", function() rows_dirty = true; request_render() end)
for _, property in ipairs({"user-data/javboss/playlist-titles", "user-data/javboss/playlist-highlights", "user-data/javboss/playlist-visuals"}) do
    mp.observe_property(property, "native", function() rows_dirty = true; request_render() end)
end

mp.register_script_message("covers-ready", function(version, data)
    if version ~= generation then return end
    local result = utils.parse_json(data)
    if type(result) ~= "table" then return end
    for key, cover in pairs(result) do
        if cover == false or (type(cover) == "table" and type(cover.path) == "string"
            and type(cover.width) == "number" and type(cover.height) == "number"
            and cover.width >= 1 and cover.width <= 512 and cover.width % 1 == 0
            and cover.height >= 1 and cover.height <= 512 and cover.height % 1 == 0) then images[key] = cover end
    end
    request_render()
end)

mp.register_script_message("thumbfast-info", function(data)
    local info = utils.parse_json(data)
    local id = type(info) == "table" and tonumber(info.overlay_id)
    if id and id >= 0 and id <= 63 and id ~= thumbnail_overlay_id then
        clear_bitmaps()
        thumbnail_overlay_id = id
        request_render()
    end
end)

mp.add_hook("on_unload", 50, save_position_before_unload)
mp.register_script_message("show", function() show_sidebar(false) end)
mp.register_script_message("hide", function() hide_sidebar_by_user(false) end)
mp.register_script_message("toggle", toggle_sidebar)
mp.register_script_message("locate", reveal_and_locate)
mp.register_script_message("toggle-cover-preview", toggle_cover_preview)
mp.register_event("file-loaded", request_render)
mp.register_event("shutdown", function()
    hide_sidebar()
    overlay:remove()
end)

request_render()
