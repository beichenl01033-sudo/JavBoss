local real_mp = require "mp"
local real_options = require "mp.options"
local real_utils = require "mp.utils"
local sidebar_path = real_mp.get_opt("sidebar-script")
local state_path = real_mp.get_opt("sidebar-state")

local function near(actual, expected)
    assert(math.abs(actual - expected) < 0.001, string.format("got %s, expected %s", actual, expected))
end

local function harness(scale, width, height, position, overrides)
    local state = {
        width = width or 1000 * scale,
        height = height or 600 * scale,
        properties = {
            ["display-hidpi-scale"] = scale,
            ["playlist-pos"] = position or 0,
            ["video-margin-ratio-right"] = 0,
            playlist = {},
        },
        observers = {},
        bindings = {},
        timers = {},
        commands = {},
        messages = {},
        bitmaps = {},
        active_bitmaps = {},
    }
    for i = 1, 40 do
        state.properties.playlist[i] = {id = i, title = "entry-" .. i}
    end
    local overlays = {}
    local function new_overlay()
        local overlay = {}
        function overlay:update()
            self.visible = true
        end
        function overlay:remove()
            self.visible = false
        end
        overlays[#overlays + 1] = overlay
        return overlay
    end
    local function property(name, fallback)
        if state.properties[name] == nil then return fallback end
        return state.properties[name]
    end
    package.loaded["mp"] = {
        get_property = property,
        get_property_number = property,
        get_property_native = property,
        set_property_number = function(name, value) state.properties[name] = value end,
        set_property_native = function(name, value) state.properties[name] = value end,
        create_osd_overlay = new_overlay,
        get_osd_size = function() return state.width, state.height end,
        get_mouse_pos = function() return state.mouse_x, state.mouse_y end,
        set_mouse_area = function(x1, y1, x2, y2) state.area = {x1, y1, x2, y2} end,
        enable_key_bindings = function() state.enabled = true end,
        disable_key_bindings = function() state.enabled = false end,
        set_key_bindings = function(bindings)
            for _, binding in ipairs(bindings) do state.bindings[binding[1]] = binding end
        end,
        observe_property = function(name, _, callback) state.observers[name] = callback end,
        add_timeout = function(_, callback) state.timers[#state.timers + 1] = callback end,
        commandv = function(...)
            local command = {...}
            state.commands[#state.commands + 1] = command
            if command[1] == "overlay-remove" then state.active_bitmaps[command[2]] = nil end
        end,
        command_native = function(command)
            state.bitmaps[#state.bitmaps+1] = command
            if command.file == state.fail_bitmap_path then return nil, "bitmap load failed" end
            state.active_bitmaps[command.id] = command
            return true
        end,
        add_hook = function() end,
        register_script_message = function(name, callback) state.messages[name] = callback end,
        register_event = function() end,
    }
    package.loaded["mp.options"] = {read_options = function(options)
        options.dock_sidebar = false -- Legacy overlay behavior is tested separately.
        -- Animation frames are covered by run_scroll_tests; elsewhere a wheel
        -- step should settle in one render so bitmap counts stay exact.
        options.smooth_scroll = false
        for key, value in pairs(overrides or {}) do options[key] = value end
    end}
    package.loaded["mp.utils"] = real_utils
    dofile(sidebar_path)
    package.loaded["mp"] = real_mp
    package.loaded["mp.options"] = real_options
    state.overlay = overlays[1]

    function state:step()
        local timers = self.timers
        self.timers = {}
        for _, callback in ipairs(timers) do callback() end
    end
    function state:flush()
        while #self.timers > 0 do
            self:step()
        end
    end
    function state:mouse(x, y)
        self.mouse_x = (x + 0.25) * self.width / self.overlay.res_x
        self.mouse_y = (y + 0.25) * self.height / self.overlay.res_y
    end
    function state:move(x, y)
        self:mouse(x, y)
        self.bindings.mouse_move[2]()
        self:flush()
    end
    function state:click(x, y)
        self:mouse(x, y)
        self.bindings.mbtn_left[3]()
        self.bindings.mbtn_left[2]()
        self:flush()
    end
    function state:wheel(direction, count)
        for _ = 1, count or 1 do
            self.bindings[direction > 0 and "wheel_down" or "wheel_up"][2]()
        end
    end
    function state:change(name, value)
        self.properties[name] = value
        assert(self.observers[name], "missing observer: " .. name)()
        self:flush()
    end
    function state:message(name)
        assert(self.messages[name], "missing script message: " .. name)()
        self:flush()
    end
    -- Returns the playlist label rendered with its centre at logical y.
    function state:label_at(y)
        local x = self.overlay.res_x - 320 + 52
        for line in self.overlay.data:gmatch("[^\n]+") do
            if line:find(string.format("\\pos(%d,%d)\\clip", x, y), 1, true) then
                return line:match("}([^}]*)$")
            end
        end
    end
    state:flush()
    if state.overlay.visible then
        assert(state.commands[1][1] == "script-message-to")
        assert(state.commands[1][2] == "modernz")
        assert(state.commands[1][3] == "osc-visibility")
        assert(state.commands[1][4] == "always")
    end
    state.commands = {}
    return state
end

local function check_layout(state, logical_width, logical_height, pane_width)
    assert(state.overlay.visible and state.enabled)
    near(state.overlay.res_x, logical_width)
    near(state.overlay.res_y, logical_height)
    local pixel_pane_width = pane_width * state.width / logical_width
    near(state.properties["user-data/javboss/playlist-sidebar-width"], pixel_pane_width)
    near(state.properties["video-margin-ratio-right"], 0)
    near(state.area[3], state.width)
    local panel_bottom = math.max(58 + 34 + 35, logical_height - 96)
    near(state.area[4], math.floor(panel_bottom * state.height / logical_height + 0.5))
    assert(state.overlay.data:find("\\fs18", 1, true), "logical font size changed")
    assert(state.overlay.data:find("\\pos(" .. (logical_width - pane_width + 52) .. ",75)", 1, true))
end

local function run_hidpi_tests()
    for _, scale in ipairs({1, 1.25, 1.5, 2}) do
        local state = harness(scale)
        check_layout(state, 1000, 600, 320)
        near(state.area[1], math.floor(675 * scale))
        state:click(900, 58 + 35 + 17)
        assert(state.commands[1][1] == "playlist-play-index")
        assert(state.commands[1][2] == 1, "click selected the wrong row")
        state:click(100, 110)
        assert(#state.commands == 1, "video click selected a playlist row")

        state:mouse(680, 200)
        state.bindings.mouse_move[2]()
        state:flush()
        near(state.area[1], 0)
        state.bindings.mbtn_left[3]()
        state:mouse(600, 200)
        state.bindings.mouse_move[2]()
        state.bindings.mbtn_left[2]()
        state:flush()
        near(state.properties["user-data/javboss/playlist-sidebar-width"], 400 * scale)
        near(state.properties["video-margin-ratio-right"], 0)
        assert(#state.commands == 1, "resize played an entry")
        state.bindings.mouse_leave[2]()
        state:flush()
        near(state.area[1], math.floor(595 * scale))
        state:wheel(1, 3)
        state:flush()
        state:click(900, 75)
        assert(state.commands[2][2] == 3, "scrolled row click is misaligned")

        state:change("fullscreen", true)
        assert(not state.overlay.visible and not state.enabled)
        near(state.properties["user-data/javboss/playlist-sidebar-width"], 0)
        near(state.properties["video-margin-ratio-right"], 0)
    end

    local fractional = harness(1.5, 1501, 901)
    check_layout(fractional, 1001, 601, 320)
    fractional:click(900, 110)
    assert(fractional.commands[1][2] == 1)
    near(fractional.area[1], math.floor(676 * 1501 / 1001))

    check_layout(harness(nil, 1000, 600), 1000, 600, 320)
    for _, scale in ipairs({0, -1, math.huge, 0 / 0}) do
        local state = harness(scale, 1000, 600)
        check_layout(state, 1000, 600, 320)
    end

    local state = harness(1)
    state:mouse(680, 200)
    state.bindings.mbtn_left[3]()
    state:mouse(600, 200)
    state.bindings.mouse_move[2]()
    state:flush()
    state.width, state.height = 2000, 1200
    state:change("display-hidpi-scale", 2)
    check_layout(state, 1000, 600, 400)
    state.bindings.mbtn_left[2]()
    assert(#state.commands == 0, "DPI change retained a stale click")
    state:click(900, 110)
    assert(state.commands[1][2] == 1)
    state.width, state.height = 1000, 600
    state:change("display-hidpi-scale", 1)
    check_layout(state, 1000, 600, 400)

    local current = harness(1, 1000, 1200, 24)
    current:change("display-hidpi-scale", 2)
    assert(current.overlay.data:find("entry-25", 1, true), "DPI change scrolled the current entry out of view")

    local closable = harness(1)
    closable:click(980, 29)
    assert(not closable.overlay.visible and not closable.enabled, "header close button did not collapse the sidebar")
    near(closable.properties["user-data/javboss/playlist-sidebar-width"], 0)

    for _, scale in ipairs({1, 1.25, 2}) do
        local grouped = harness(scale, nil, nil, nil, {cover_preview=false})
        grouped.properties.playlist = {{id=101, filename="a"}, {id=102, filename="a"}, {id=103, filename="b"}}
        grouped.properties["user-data/javboss/playlist-highlights"] = {
            ["101"]={video_id=1, video_title="Video A", time=0, label="First"},
            ["102"]={video_id=1, video_title="Video A", time=12, label="Second"},
            ["103"]={video_id=2, video_title="Video B", time=30, label="Third"},
        }
        grouped:change("user-data/javboss/playlist-visuals", {generation="test", entries={
            ["101"]={key="a", title="Video A"}, ["102"]={key="a", title="Video A"}, ["103"]={key="b", title="Video B"},
        }})
        local _, title_count = grouped.overlay.data:gsub("Video A", "")
        assert(title_count == 1, "repeated the video cover/title for every highlight")
        local request = grouped.properties["user-data/javboss/playlist-cover-request"]
        assert(#request.keys == 2 and request.keys[1] == "a" and request.keys[2] == "b", "did not share artwork between highlights")
        grouped:click(900, 170)
        assert(grouped.commands[#grouped.commands][1] == "playlist-play-index" and grouped.commands[#grouped.commands][2] == 1, "second highlight played the first one")
        local command_count = #grouped.commands
        grouped:click(975, 90)
        assert(#grouped.commands == command_count, "folding a group started playback")
        assert(not grouped.overlay.data:find("Second", 1, true), "group did not fold")
        grouped:change("playlist-pos", 1)
        assert(not grouped.overlay.data:find("Second", 1, true), "advancing a point reopened a manually folded video")
        grouped:click(900, 202)
        assert(grouped.commands[#grouped.commands][2] == 2, "folded groups broke native indices")
        grouped:click(730, 90)
        assert(grouped.commands[#grouped.commands][2] == 0 and grouped.overlay.data:find("Second", 1, true), "cover click did not open/play the first highlight")
        grouped.messages["covers-ready"]("stale", real_utils.format_json({a={path="cover.bgra",width=128,height=128}}))
        grouped:flush()
        assert(#grouped.bitmaps == 0, "accepted artwork from an old playlist")
        grouped.messages["covers-ready"]("test", real_utils.format_json({a={path="cover.bgra",width=128,height=128}, b=false}))
        grouped:flush()
        assert(#grouped.bitmaps == 1, "cover repeated for each highlight")
        local bitmap = grouped.bitmaps[1]
        near(bitmap.x, math.floor(698*scale+0.5))
        near(bitmap.y, math.floor(66*scale+0.5))
        near(bitmap.dw, math.floor(48*scale+0.5))
        assert(bitmap.id ~= 42, "reused timeline thumbnail bitmap ID")
        grouped.messages["thumbfast-info"](real_utils.format_json({overlay_id=0}))
        grouped:flush()
        assert(grouped.bitmaps[#grouped.bitmaps].id ~= 0, "ignored thumbfast's custom bitmap ID")
        grouped:click(980, 29)
        assert(not grouped.overlay.visible, "closing left artwork visible")
        assert(grouped.commands[#grouped.commands][4] == "auto", "closing hid bottom controls")
    end

    local normal = harness(1, nil, nil, nil, {cover_preview=false})
    local entries = {}
    for i=1,40 do entries[tostring(i)]={key="video-"..i, title="Movie "..i} end
    normal:change("user-data/javboss/playlist-visuals", {generation="normal",entries=entries})
    assert(#normal.properties["user-data/javboss/playlist-cover-request"].keys == 6, "requested artwork outside the viewport")
    normal:wheel(1, 3)
    normal:flush()
    normal:click(900, 90)
    assert(normal.commands[#normal.commands][2] == 3, "normal cover rows lost scroll position")

    for _, scale in ipairs({1, 1.25, 2}) do
        local preview = harness(scale)
        preview:change("user-data/javboss/playlist-visuals", {generation="preview", entries=entries})
        assert(preview.properties["user-data/javboss/playlist-preview-visible"] == true)
        near(preview.properties["user-data/javboss/playlist-sidebar-width"], 560*scale)
        near(preview.properties["video-margin-ratio-right"], 0)
        assert(preview.overlay.data:find("Movie 6", 1, true) and not preview.overlay.data:find("Movie 7", 1, true), "large preview consumed list rows")
        preview:mouse(600, 150)
        preview.bindings.mouse_move[2]()
        preview:flush()
        near(preview.properties["user-data/javboss/playlist-preview-index"], 1)
        assert(#preview.commands == 0, "hover started playback")
        local request = preview.properties["user-data/javboss/playlist-cover-request"]
        assert(request.keys[1] == "video-2", "preview was not prioritized")
        preview:mouse(900, 180)
        preview.bindings.mouse_move[2]()
        preview:flush()
        near(preview.properties["user-data/javboss/playlist-preview-index"], 1)
        preview:click(900, 180)
        assert(#preview.commands == 0, "clicking the preview started playback")
        preview.messages["covers-ready"]("preview", real_utils.format_json({["video-2"]={path="poster.bgra",width=256,height=512}}))
        preview:flush()
        local large, mini
        for _, bitmap in pairs(preview.active_bitmaps) do
            if bitmap.dw > 48*scale then large = bitmap else mini = bitmap end
        end
        assert(large and mini, "large preview and thumbnail did not share artwork")
        near(large.dw, math.floor(144*scale+0.5))
        near(large.dh, math.floor(288*scale+0.5))
        near(mini.dw, math.floor(24*scale+0.5))
        near(mini.dh, math.floor(48*scale+0.5))
        assert(large.id ~= mini.id and large.id ~= 42 and mini.id ~= 42)
        preview:change("playlist-pos", 2)
        near(preview.properties["user-data/javboss/playlist-preview-index"], 2)
        preview:mouse(600, 150)
        preview.bindings.mouse_move[2]()
        preview:flush()
        preview.bindings.mouse_leave[2]()
        preview:flush()
        near(preview.properties["user-data/javboss/playlist-preview-index"], 2)
        preview:click(933, 29)
        assert(preview.properties["user-data/javboss/playlist-preview-visible"] == false)
        near(preview.properties["user-data/javboss/playlist-sidebar-width"], 320*scale)
        assert(preview.overlay.data:find("Movie 6", 1, true), "closing preview changed list density")
        preview:click(900, 150)
        assert(preview.commands[#preview.commands][1] == "playlist-play-index" and preview.commands[#preview.commands][2] == 1, "closing preview broke row hit testing")
        preview:click(933, 29)
        assert(preview.properties["user-data/javboss/playlist-preview-visible"] == true)
        near(preview.properties["video-margin-ratio-right"], 0)
        preview:change("fullscreen", true)
        assert(not preview.overlay.visible and next(preview.active_bitmaps) == nil, "fullscreen retained a preview bitmap")
    end

    -- Cached artwork must survive ASS-only changes. Replacing an occupied
    -- bitmap ID is intentional; removing it first exposes a blank frame.
    for _, scale in ipairs({1, 1.25, 2}) do
        local stable = harness(scale)
        stable:change("user-data/javboss/playlist-visuals", {generation="stable",entries=entries})
        local covers = {}
        for i=1,40 do covers["video-"..i]={path="poster-"..i..".bgra",width=256,height=512} end
        stable.messages["covers-ready"]("stable",real_utils.format_json(covers))
        stable:flush()
        local serial = stable.properties["user-data/javboss/playlist-cover-request"].serial
        local function expect_changes(adds, removes, action)
            local previous_adds, previous_commands = #stable.bitmaps, #stable.commands
            action()
            stable:flush()
            local removed = 0
            for index=previous_commands+1,#stable.commands do
                if stable.commands[index][1] == "overlay-remove" then removed=removed+1 end
            end
            assert(#stable.bitmaps-previous_adds == adds, "redrew unchanged cached artwork")
            assert(removed == removes, "removed a bitmap before replacing it")
        end
        expect_changes(0,0,function()
            stable:mouse(600,80); stable.bindings.mouse_move[2]()
        end)
        expect_changes(1,0,function()
            stable:mouse(600,150); stable.bindings.mouse_move[2]()
        end)
        expect_changes(0,0,function()
            stable:mouse(610,155); stable.bindings.mouse_move[2]()
            stable.messages["covers-ready"]("stable",real_utils.format_json(covers))
        end)
        expect_changes(0,0,function()
            stable:mouse(440,155); stable.bindings.mouse_move[2]()
        end)
        expect_changes(0,0,function()
            stable:mouse(440,165); stable.bindings.mouse_move[2]()
        end)
        expect_changes(6,0,function()
            stable:mouse(900,165); stable.bindings.mouse_move[2]()
            stable.bindings.wheel_down[2]()
        end)
        assert(stable.properties["user-data/javboss/playlist-cover-request"].serial == serial,
            "hover requested artwork already in the Lua cache")
        stable.fail_bitmap_path="broken.bgra"
        stable.messages["covers-ready"]("stable",real_utils.format_json({["video-2"]={path="broken.bgra",width=256,height=512}}))
        stable:flush()
        for _, bitmap in pairs(stable.active_bitmaps) do
            assert(bitmap.file ~= "poster-2.bgra", "failed preview retained the previous image")
        end
        stable.messages.hide(); stable:flush()
        assert(next(stable.active_bitmaps)==nil, "hiding left cached artwork visible")
        stable.messages.show(); stable:flush()
        assert(next(stable.active_bitmaps)~=nil, "reopening did not restore artwork")
        stable:change("user-data/javboss/playlist-visuals", {generation="replacement",entries=entries})
        assert(next(stable.active_bitmaps)==nil, "new playlist retained old artwork")
    end

    local narrow = harness(1, 640, 600)
    narrow:change("user-data/javboss/playlist-visuals", {generation="narrow", entries=entries})
    assert(not narrow.properties["user-data/javboss/playlist-preview-visible"], "preview squeezed a narrow list")
    near(narrow.properties["user-data/javboss/playlist-sidebar-width"], 320)
    narrow.width = 1000
    narrow:change("osd-dimensions", {})
    assert(narrow.properties["user-data/javboss/playlist-preview-visible"], "wider window did not restore preview")
    narrow.height = 300
    narrow:change("osd-dimensions", {})
    assert(not narrow.properties["user-data/javboss/playlist-preview-visible"], "preview overflowed a short window")

    local points = harness(1)
    points.properties.playlist = {{id=101,filename="a"},{id=102,filename="a"},{id=103,filename="b"}}
    points.properties["user-data/javboss/playlist-highlights"] = {
        ["101"]={video_id=1,video_title="Video A",time=0,label="First"},
        ["102"]={video_id=1,video_title="Video A",time=12,label="Second"},
        ["103"]={video_id=2,video_title="Video B",time=30,label="Third"},
    }
    points:change("user-data/javboss/playlist-visuals", {generation="points",entries={
        ["101"]={key="a",title="Video A"},["102"]={key="a",title="Video A"},["103"]={key="b",title="Video B"},
    }})
    points:mouse(600, 170)
    points.bindings.mouse_move[2]()
    points:flush()
    near(points.properties["user-data/javboss/playlist-preview-index"], 1)
    assert(points.properties["user-data/javboss/playlist-cover-request"].keys[1] == "a", "highlight did not preview its own video")
    points:click(600, 170)
    assert(points.commands[#points.commands][2] == 1, "preview broke highlight selection")
    local count = #points.commands
    points:click(735, 90)
    assert(#points.commands == count and not points.overlay.data:find("Second", 1, true), "preview broke group folding")
    points:click(933, 29)
    points:click(900, 170)
    assert(points.commands[#points.commands][2] == 2, "folded preview groups lost native indices")

    local shared = harness(1)
    shared.properties.playlist = points.properties.playlist
    shared.properties["user-data/javboss/playlist-highlights"] = points.properties["user-data/javboss/playlist-highlights"]
    shared:change("user-data/javboss/playlist-visuals", {generation="shared",entries={
        ["101"]={key="a",title="Video A"},["102"]={key="a",title="Video A"},["103"]={key="b",title="Video B"},
    }})
    shared.messages["covers-ready"]("shared",real_utils.format_json({
        a={path="shared-a.bgra",width=256,height=512},b={path="shared-b.bgra",width=256,height=512},
    }))
    shared:flush()
    local shared_adds, shared_commands = #shared.bitmaps,#shared.commands
    shared:mouse(600,170); shared.bindings.mouse_move[2](); shared:flush()
    near(shared.properties["user-data/javboss/playlist-preview-index"],1)
    assert(#shared.bitmaps==shared_adds and #shared.commands==shared_commands,
        "moving between a video's highlights rebuilt its shared cover")
    shared:mouse(600,220); shared.bindings.mouse_move[2](); shared:flush()
    assert(#shared.bitmaps==shared_adds+1 and #shared.commands==shared_commands,
        "switching highlight videos rebuilt all covers")

    local docked = harness(1, 960, 640, 0, {dock_sidebar=true})
    docked:change("user-data/javboss/playlist-visuals", {generation="dock",entries=entries})
    assert(docked.properties["user-data/javboss/window-dock-request"].preferred == 560, "preferred dock width depended on cramped render width")
    assert(docked.properties["video-margin-ratio-right"] > 0, "fallback sidebar covered the video")
    docked.width = 1520
    docked:change("user-data/javboss/window-dock-layout", {expanded=true,controls_width=960,window_width=1520})
    near(docked.properties["user-data/javboss/playlist-sidebar-width"], 560)
    near(docked.properties["video-margin-ratio-right"], 560/1520)
    near(docked.properties["user-data/javboss/window-dock-request"].preferred, 560)
    docked:mouse(960,200)
    docked.bindings.mbtn_left[3]()
    docked:mouse(900,200)
    docked.bindings.mouse_move[2]()
    docked:flush()
    near(docked.properties["user-data/javboss/window-dock-request"].preferred,560)
    docked.bindings.mbtn_left[2]()
    docked:flush()
    assert(docked.properties["user-data/javboss/window-dock-request"].preferred>560,"width drag did not commit on release")
    docked.messages.hide()
    docked:flush()
    near(docked.properties["user-data/javboss/window-dock-request"].preferred, 0)
    near(docked.properties["video-margin-ratio-right"], 0)
end

local function run_scroll_tests()
    -- 40 plain entries; 11 rows fit between the header and the footer at 1000x600.
    local state = harness(1, nil, nil, nil, {smooth_scroll = true})
    assert(state:label_at(75) == "entry-1")
    state:wheel(1)
    state:step()
    local moving = false
    for line in state.overlay.data:gmatch("[^\n]+") do
        local y = line:match("\\pos%(732,(%d+)%)\\clip.*}entry%-2$")
        if y and tonumber(y) > 75 and tonumber(y) < 110 then moving = true end
    end
    assert(moving, "wheel step did not glide between rows")
    state:flush()
    assert(state:label_at(75) == "entry-2", "one wheel step must move exactly one row")
    assert(state.overlay.data:find("2–12 / 40 · ", 1, true), "footer does not show the visible range")
    assert(state.overlay.data:find("↑ 回到第 1 个", 1, true), "footer does not offer to return to the current entry")
    assert(state.overlay.data:find("2A2D35", 1, true), "scrollbar track missing")

    state:wheel(1, 30)
    state:flush()
    assert(state:label_at(75) == "entry-30", "scrolling must stop at the last page")
    assert(state.overlay.data:find("30–40 / 40 · ", 1, true), "range missing at the last page")
    state:click(900, 487)
    assert(state:label_at(75) == "entry-1", "footer click did not return to the current entry")
    assert(#state.commands == 0, "footer click played an entry")

    state:change("playlist-pos", 29)
    assert(state:label_at(58 + 10 * 35 + 17) == "entry-30", "current entry not kept in view")
    state:wheel(-1, 40)
    state:flush()
    assert(state.overlay.data:find("1–11 / 40 · ", 1, true) and state.overlay.data:find("↓ 回到第 30 个", 1, true))
    state:message("locate")
    assert(state:label_at(75) == "entry-25", "locate must centre the current entry")

    -- Pressing the bottom of the scrollbar track jumps to the end; dragging follows.
    state:mouse(996, 465)
    state.bindings.mbtn_left[3]()
    state:flush()
    assert(state:label_at(75) == "entry-30", "track press did not jump")
    state:mouse(996, 62)
    state.bindings.mouse_move[2]()
    state:flush()
    assert(state:label_at(75) == "entry-1", "thumb drag did not follow the mouse")
    state.bindings.mbtn_left[2]()
    state:flush()
    assert(#state.commands == 0, "scrollbar drag played an entry")

    state:move(900, 110)
    assert(state.overlay.data:find("383029", 1, true), "hovered row is not highlighted")
    local function hovered_label()
        for line in state.overlay.data:gmatch("[^\n]+") do
            if line:find("&H383029&", 1, true) then
                local y = tonumber(line:match("m %d+ (%d+) l"))
                return state:label_at(y - 2 + 17)
            end
        end
    end
    local before = hovered_label()
    state:wheel(1)
    state:flush()
    assert(hovered_label() ~= before and hovered_label() ~= nil, "hover stayed on the row that scrolled away")
    state:wheel(-1)
    state:flush()
    state.bindings.mouse_leave[2]()
    state:flush()
    assert(not state.overlay.data:find("383029", 1, true), "hover highlight survived mouse leave")

    -- Cover rows slide too, but a bitmap is only placed once its row is fully inside the list.
    local covered = harness(1, nil, nil, nil, {smooth_scroll = true, cover_preview = false})
    local entries, covers = {}, {}
    for i = 1, 40 do
        entries[tostring(i)] = {key = "video-" .. i, title = "Movie " .. i}
        covers["video-" .. i] = {path = "poster-" .. i .. ".bgra", width = 256, height = 512}
    end
    covered:change("user-data/javboss/playlist-visuals", {generation = "covered", entries = entries})
    covered.messages["covers-ready"]("covered", real_utils.format_json(covers))
    covered:flush()
    covered:wheel(1)
    covered:step()
    for _, bitmap in pairs(covered.active_bitmaps) do
        assert(bitmap.y >= 58 and bitmap.y + bitmap.dh <= 470, "a sliding cover was drawn outside the list")
    end
    covered:flush()
    local data = covered.overlay.data .. "\n"
    assert(data:find("}Movie 2\n", 1, true) and not data:find("}Movie 1\n", 1, true), "cover rows did not settle one row down")
end

local function run_tooltip_tests()
    local state = harness(1)
    local title = string.rep("很长的中文标题", 20)
    state.properties.playlist[2].title = title
    state:change("playlist", state.properties.playlist)
    state:move(900, 110)
    assert(state.overlay.data:find("F2F3F5", 1, true), "truncated title has no tooltip")
    state:move(900, 75)
    assert(not state.overlay.data:find("F2F3F5", 1, true), "short title shows a tooltip")
end

local function run_toggle_tests()
    local state = harness(1, nil, nil, 0, {state_file = state_path})
    state:message("toggle")
    assert(not state.overlay.visible and not state.enabled, "toggle did not hide the sidebar")
    near(state.properties["video-margin-ratio-right"], 0)
    state:message("toggle")
    check_layout(state, 1000, 600, 320)

    local full = harness(1)
    full:change("fullscreen", true)
    assert(not full.overlay.visible, "fullscreen shows the sidebar by default")
    full:message("toggle")
    assert(full.overlay.visible and full.enabled, "toggle did not show the sidebar in fullscreen")
    full:change("fullscreen", false)
    assert(full.overlay.visible, "leaving fullscreen hid the sidebar")

    -- Other scripts hide the list temporarily; that must not be remembered.
    state:message("hide")
    local after_hide = harness(1, nil, nil, 0, {state_file = state_path})
    assert(after_hide.overlay.visible, "a script hide was persisted")

    -- Width and the user's hidden state survive a new player process.
    state:message("show")
    state:mouse(680, 200)
    state.bindings.mouse_move[2]()
    state.bindings.mbtn_left[3]()
    state:mouse(600, 200)
    state.bindings.mouse_move[2]()
    state.bindings.mbtn_left[2]()
    state:flush()
    state:message("toggle")
    local restored = harness(1, nil, nil, 0, {state_file = state_path})
    assert(not restored.overlay.visible, "hidden state was not restored")
    restored:message("toggle")
    check_layout(restored, 1000, 600, 400)
end
local function run_tests()
    run_hidpi_tests()
    run_scroll_tests()
    run_tooltip_tests()
    if state_path and state_path ~= "" then
        run_toggle_tests()
    end
end

local ok, err = pcall(run_tests)
if ok then
    real_mp.msg.info("SIDEBAR_HIDPI_TESTS_PASSED")
else
    real_mp.msg.error(tostring(err))
end
real_mp.commandv("quit", ok and 0 or 1)
