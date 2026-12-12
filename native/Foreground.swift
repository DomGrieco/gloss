import AppKit
import ApplicationServices
import Foundation

// Hold the originating app for a single dictation. Only the app name,
// bundle ID and insert capability cross back into Gloss. No window titles,
// field values, selected text or screen images are read.
struct Destination: Encodable {
    let bundleId: String
    let name: String
    let canInsert: Bool
}

func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value
}

func writableField(_ pid: pid_t) -> AXUIElement? {
    // Never prompt for or change macOS Accessibility permissions.
    guard AXIsProcessTrusted() else { return nil }
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.25)
    guard let value = attribute(app, kAXFocusedUIElementAttribute),
          CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    let field = value as! AXUIElement
    guard let role = attribute(field, kAXRoleAttribute) as? String,
          [kAXTextAreaRole, kAXTextFieldRole].contains(role),
          attribute(field, kAXSubroleAttribute) as? String != kAXSecureTextFieldSubrole,
          let selection = attribute(field, kAXSelectedTextRangeAttribute),
          CFGetTypeID(selection) == AXValueGetTypeID() else { return nil }
    var range = CFRange(location: 0, length: 0)
    var writable = DarwinBoolean(false)
    guard AXValueGetValue(selection as! AXValue, .cfRange, &range), range.length == 0,
          AXUIElementIsAttributeSettable(field, kAXSelectedTextAttribute as CFString, &writable) == .success,
          writable.boolValue else { return nil }
    return field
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
    let original = shell ? nil : writableField(active.processIdentifier)
    let destination = Destination(bundleId: id, name: name, canInsert: original != nil)
    var data = try JSONEncoder().encode(destination)
    data.append(10)
    FileHandle.standardOutput.write(data)
    guard let line = readLine(), !active.isTerminated else { return }
    let request = try JSONDecoder().decode([String:String].self, from: Data(line.utf8))
    let automatic = request["mode"] == "automatic"
    guard automatic || request["mode"] == "return" || request["mode"] == "insert" else { return }
    // A background dictation can never reactivate an app after a focus change.
    if !automatic {
        guard active.activate(options: []) else { return }
        for _ in 0..<20 {
            if workspace.frontmostApplication == active { break }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.04))
        }
    }
    guard workspace.frontmostApplication == active else { return }
    if automatic || request["mode"] == "insert", let original, let text = request["text"],
       let current = writableField(active.processIdentifier), CFEqual(original, current),
       workspace.frontmostApplication == active,
       AXUIElementSetAttributeValue(current, kAXSelectedTextAttribute as CFString, text as CFString) == .success {
        FileHandle.standardOutput.write(Data("inserted\n".utf8))
    } else {
        FileHandle.standardOutput.write(Data("returned\n".utf8))
    }
}

try run()
