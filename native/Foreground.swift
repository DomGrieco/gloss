import AppKit
import ApplicationServices
import Foundation

// Keep the app, window and field handles in this one-shot helper. Never read
// window titles, field values, selected text or the previous clipboard.
struct Destination: Encodable {
    let bundleId: String
    let name: String
    let canInsert: Bool
    let accessDenied: Bool
}

func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value
}

func element(_ source: AXUIElement, _ key: String) -> AXUIElement? {
    guard let value = attribute(source, key),
          CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}

func writable(_ field: AXUIElement, _ key: String) -> Bool {
    var flag = DarwinBoolean(false)
    return AXUIElementIsAttributeSettable(field, key as CFString, &flag) == .success && flag.boolValue
}

// Some native fields omit optional attributes. A timeout, malformed value
// or failed query must never act like an omitted safety check.
func checkIfPresent<T>(_ field: AXUIElement, _ key: String, _ check: (T) -> Bool) -> Bool {
    var value: CFTypeRef?
    switch AXUIElementCopyAttributeValue(field, key as CFString, &value) {
    case .attributeUnsupported, .noValue:
        return true
    case .success:
        guard let typed = value as? T else { return false }
        return check(typed)
    default:
        return false
    }
}

func collapsed(_ selection: CFTypeRef) -> Int? {
    guard CFGetTypeID(selection) == AXValueGetTypeID() else { return nil }
    var range = CFRange(location: 0, length: 0)
    guard AXValueGetValue(selection as! AXValue, .cfRange, &range),
          range.location >= 0, range.location != NSNotFound, range.length == 0 else { return nil }
    return range.location
}

func caret(_ field: AXUIElement) -> Int? {
    guard let selection = attribute(field, kAXSelectedTextRangeAttribute),
          let position = collapsed(selection),
          checkIfPresent(field, kAXSelectedTextRangesAttribute, { (ranges: [CFTypeRef]) in
              ranges.count == 1 && collapsed(ranges[0]) == position
          }) else { return nil }
    return position
}

func children(_ parent: AXUIElement) -> [AXUIElement] {
    attribute(parent, kAXChildrenAttribute) as? [AXUIElement] ?? []
}

// Only the app's standard Edit > Paste command. Do not dispatch a shortcut
// to the system or guess at other commands that happen to be bound to V.
func pasteItem(_ app: AXUIElement) -> AXUIElement? {
    guard let bar = element(app, kAXMenuBarAttribute),
          let edit = children(bar).first(where: { attribute($0, kAXTitleAttribute) as? String == "Edit" }),
          let menu = children(edit).first, attribute(menu, kAXRoleAttribute) as? String == kAXMenuRole
    else { return nil }
    return children(menu).first {
        attribute($0, kAXRoleAttribute) as? String == kAXMenuItemRole &&
        (attribute($0, kAXMenuItemCmdCharAttribute) as? String)?.lowercased() == "v" &&
        attribute($0, kAXMenuItemCmdModifiersAttribute) as? Int == 0 &&
        attribute($0, kAXEnabledAttribute) as? Bool == true &&
        attribute($0, kAXTitleAttribute) as? String == "Paste"
    }
}

@MainActor
struct Target {
    let owner: NSRunningApplication
    let app: AXUIElement
    let window: AXUIElement
    let field: AXUIElement
    let position: Int
    let chromium: Bool

    init?(_ owner: NSRunningApplication) {
        self.owner = owner
        app = AXUIElementCreateApplication(owner.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 0.25)
        // Querying the app role initializes Electron's accessibility tree.
        // Wait only for a missing node in the same window at shortcut start.
        guard attribute(app, kAXRoleAttribute) as? String == kAXApplicationRole,
              let window = element(app, kAXFocusedWindowAttribute) else { return nil }
        self.window = window
        var focus = element(app, kAXFocusedUIElementAttribute)
        let deadline = ProcessInfo.processInfo.systemUptime + 0.15
        while focus == nil && ProcessInfo.processInfo.systemUptime < deadline {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.015))
            guard NSWorkspace.shared.frontmostApplication == owner,
                  element(app, kAXFocusedWindowAttribute) == window else { return nil }
            focus = element(app, kAXFocusedUIElementAttribute)
        }
        guard let field = focus, let position = caret(field) else { return nil }
        self.field = field
        self.position = position
        chromium = attribute(field, "ChromeAXNodeId") != nil
        guard isCurrent() else { return nil }
    }

    func isCurrent() -> Bool {
        var pid: pid_t = 0
        guard AXIsProcessTrusted(), !owner.isTerminated, NSWorkspace.shared.frontmostApplication == owner,
              AXUIElementGetPid(field, &pid) == .success, pid == owner.processIdentifier,
              element(app, kAXFocusedWindowAttribute) == window,
              element(field, kAXWindowAttribute) == window,
              let role = attribute(field, kAXRoleAttribute) as? String,
              [kAXTextAreaRole, kAXTextFieldRole].contains(role),
              checkIfPresent(field, kAXSubroleAttribute, { (role: String) in role != kAXSecureTextFieldSubrole }),
              checkIfPresent(field, kAXEnabledAttribute, { (enabled: Bool) in enabled }),
              attribute(field, kAXFocusedAttribute) as? Bool == true else { return false }
        if chromium {
            guard attribute(field, kAXEnabledAttribute) as? Bool == true,
                  // Older macOS SDKs do not expose the Swift constant.
                  element(field, "AXEditableAncestor") == field,
                  writable(field, kAXValueAttribute) else { return false }
        } else if !writable(field, kAXSelectedTextAttribute) {
            return false
        }
        // NSWorkspace may cache the frontmost app until the next run loop.
        // Ask the original app for its live state immediately before dispatch.
        return element(app, kAXFocusedUIElementAttribute) == field && caret(field) == position &&
            attribute(app, kAXFrontmostAttribute) as? Bool == true
    }

    func insert(_ text: String) -> String {
        guard isCurrent() else { return "returned" }
        let action: AXError
        if chromium {
            // Chromium can acknowledge AXSelectedText without editing. Choose
            // Paste up front, never as a retry after an ambiguous write.
            var pid: pid_t = 0
            guard let paste = pasteItem(app), AXUIElementGetPid(paste, &pid) == .success,
                  pid == owner.processIdentifier, isCurrent() else { return "returned" }
            let board = NSPasteboard.general
            let generation = board.prepareForNewContents(with: [.currentHostOnly])
            guard board.setString(text, forType: .string) else { return "copyFailed" }
            let ready = isCurrent()
            guard board.changeCount == generation else { return "copyFailed" }
            guard ready else { return "copied" }
            action = AXUIElementPerformAction(paste, kAXPressAction as CFString)
        } else {
            action = AXUIElementSetAttributeValue(field, kAXSelectedTextAttribute as CFString, text as CFString)
        }
        // Confirm movement without fetching the value. A late or transformed
        // paste must never lead to a second insertion or a false success.
        guard action == .success else { return "unconfirmed" }
        let length = text.utf16.count
        for _ in 0..<12 {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.025))
            guard NSWorkspace.shared.frontmostApplication == owner,
                  element(app, kAXFocusedWindowAttribute) == window,
                  element(app, kAXFocusedUIElementAttribute) == field else { break }
            // Empty rich editors can report one placeholder line break
            // before pasting, so total character counts are unreliable.
            if let after = caret(field), after - position == length { return "inserted" }
        }
        return "unconfirmed"
    }
}

@MainActor
func run() throws {
    let workspace = NSWorkspace.shared
    guard let active = workspace.frontmostApplication,
          let id = active.bundleIdentifier, let name = active.localizedName,
          id != "local.gloss.studio", id != "com.github.Electron" else { return }
    // Shells can execute multi-line input automatically. Always leave paste
    // decisions there to the user.
    let shell = ["terminal", "iterm", "ghostty", "warp", "kitty", "wezterm", "alacritty"]
        .contains { id.lowercased().contains($0) }
    let trusted = AXIsProcessTrusted()
    let original = shell || !trusted ? nil : Target(active)
    let destination = Destination(bundleId: id, name: name, canInsert: original != nil, accessDenied: !trusted)
    var data = try JSONEncoder().encode(destination)
    data.append(10)
    FileHandle.standardOutput.write(data)
    guard let line = readLine() else { return }
    let request = try JSONDecoder().decode([String:String].self, from: Data(line.utf8))
    let automatic = request["mode"] == "automatic"
    guard automatic || request["mode"] == "return" || request["mode"] == "insert" else { return }
    // Distinguish a known non-attempt from a helper that exits mid-edit.
    var result = "missing"
    defer { FileHandle.standardOutput.write(Data((result + "\n").utf8)) }
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.01))
    guard !active.isTerminated else { return }
    // A background dictation can never reactivate an app after a focus change.
    if !automatic {
        guard active.activate(options: []) else { return }
        for _ in 0..<20 {
            if workspace.frontmostApplication == active { break }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.04))
        }
    }
    guard workspace.frontmostApplication == active else { return }
    result = "returned"
    if automatic || request["mode"] == "insert", let original, let text = request["text"], !text.isEmpty {
        result = original.insert(text)
    }
}

try run()
