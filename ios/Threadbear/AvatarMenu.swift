import PhotosUI
import SwiftUI
import ThreadbearKit

/// A picture on its way to the backend, or being taken away.
enum PictureChange {
    case none
    /// The new one shows at once, under a spinner; nil: it's being removed.
    case saving(UIImage?)

    var isSaving: Bool { if case .saving = self { true } else { false } }
}

/// Your picture at the left of the Inbox's search, and the menu under it, with
/// Settings in it (Mike picked A, review 4ce02350, 28 Dec 2026).
struct AvatarMenu: View {
    /// The pages it opens. The Inbox pushes them (its one destination).
    enum Page { case settings, runnerOrder }

    @Environment(AppModel.self) private var model
    let open: (Page) -> Void
    @State private var choosing = false
    @State private var chosen: PhotosPickerItem?

    static let size: CGFloat = 48

    var body: some View {
        Menu {
            Section(model.profile.name ?? "") {
                Button("Settings", systemImage: "gearshape") { open(.settings) }
                if model.canChooseNotifications {
                    Menu("Notify me", systemImage: "bell") {
                        Picker("Notify me", selection: Binding(get: { model.notifyMode }, set: { model.setNotifyMode($0) })) {
                            ForEach(NotifyMode.allCases, id: \.self) { Text($0.label).tag($0) }
                        }
                    }
                }
                if !model.runners.isEmpty { runners }
            }
            if model.canChangePicture {
                Section {
                    Button("Change picture", systemImage: "person.crop.circle") { choosing = true }
                    if model.profile.picture != nil {
                        Button("Remove picture", systemImage: "trash", role: .destructive) { model.removePicture() }
                    }
                }
                .disabled(model.pictureChange.isSaving)
            }
        } label: { AvatarFace(size: Self.size) }
        .menuOrder(.fixed)
        .buttonStyle(.plain)
        .accessibilityLabel(model.profile.name ?? "You")
        .accessibilityHint("Settings and your picture")
        .accessibilityValue(model.pictureChange.isSaving ? "Saving your picture" : "")
        .photosPicker(isPresented: $choosing, selection: $chosen, matching: .images, preferredItemEncoding: .current)
        .onChange(of: chosen) { _, item in
            guard let item else { return }
            chosen = nil
            model.changePicture { try? await item.loadTransferable(type: Data.self) }
        }
    }

    private var runners: some View {
        Menu {
            // Only to read: which are on.
            ForEach(model.runners) { runner in
                Button {} label: {
                    Text(runner.name)
                    Text(runner.isOnline(at: model.now) ? "Online" : "Last seen \(RelativeTime.clock(runner.lastSeenAt, now: model.now))")
                }
                .disabled(true)
            }
            if model.canChooseRunner {
                Section { Button("Change the order", systemImage: "arrow.up.arrow.down") { open(.runnerOrder) } }
            }
        } label: {
            Label("Runners", systemImage: "laptopcomputer")
            Text(runnersLine)
        }
    }

    private var runnersLine: String {
        let online = model.runners.filter { $0.isOnline(at: model.now) }
        return switch online.count {
        case 0: "None online"
        case 1: "\(online[0].name) online"
        default: "\(online.count) online"
        }
    }
}

/// The picture in a circle, else the name's first letter, else a person.
struct AvatarFace: View {
    @Environment(AppModel.self) private var model
    var size: CGFloat

    var body: some View {
        Group {
            if let image = shown {
                Image(uiImage: image).resizable().interpolation(.high).aspectRatio(contentMode: .fill)
            } else if let url = model.profile.picture, !model.pictureChange.isSaving, !ProjectPictures.shared.hasFailed(url) {
                // On its way: a letter would only flash before it.
                Look.tile
            } else if let letter = model.profile.letter {
                Text(letter)
                    .font(.system(size: size * 0.44, weight: .semibold, design: .rounded))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color.accentColor)
            } else {
                Image(systemName: "person.fill")
                    .font(.system(size: size * 0.42))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Look.tile)
            }
        }
        .frame(width: size, height: size)
        .overlay {
            if model.pictureChange.isSaving {
                Color.black.opacity(0.35)
                ProgressView().tint(.white)
            }
        }
        .clipShape(Circle())
        .contentShape(Circle())
        // One that couldn't be fetched offline shows once there's a connection.
        .onChange(of: model.connected) { _, up in
            if up, let url = model.profile.picture { ProjectPictures.shared.retry(url) }
        }
    }

    private var shown: UIImage? {
        if case .saving(let new) = model.pictureChange { return new }
        return model.profile.picture.flatMap { ProjectPictures.shared.image(at: $0) }
    }
}

extension PhoneProfile {
    private static let key = "profile"

    static func lastHeard() -> PhoneProfile {
        UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(PhoneProfile.self, from: $0) } ?? PhoneProfile()
    }

    static func remember(_ profile: PhoneProfile?) {
        UserDefaults.standard.set(profile.flatMap { try? JSONEncoder().encode($0) }, forKey: key)
    }
}

extension AppModel {
    /// Not in the demo, which has nowhere to keep one.
    var canChangePicture: Bool { !isFake && connected && (apiVersion ?? 0) >= BackendCompatibility.profileAPIVersion }

    func receiveProfile(_ heard: PhoneProfile) {
        if profile != heard { profile = heard }
        if !isFake { PhoneProfile.remember(heard) }
    }

    func forgetProfile() {
        profile = PhoneProfile()
        pictureChange = .none
        PhoneProfile.remember(nil)
    }

    func changePicture(_ load: @escaping @Sendable () async -> Data?) {
        savePicture(showing: shownPicture) { model, live in
            let ready = await Task.detached(priority: .userInitiated) { await load().flatMap(PhotoPrep.portrait(from:)) }.value
            guard let ready else { throw TransportError.server("That photo couldn't be read.") }
            model.pictureChange = .saving(UIImage(cgImage: ready.thumbnail))
            let storageId = try await live.uploadPhoto(ready.jpeg)
            do { return try await live.setProfilePicture(storageId) } catch {
                try? await live.discardPhoto(storageId)
                throw error
            }
        }
    }

    func removePicture() {
        savePicture(showing: nil) { _, live in try await live.setProfilePicture(nil) }
    }

    private var shownPicture: UIImage? { profile.picture.flatMap { ProjectPictures.shared.image(at: $0) } }

    /// One change at a time. What comes back is shown only while it's still
    /// the same pairing's, and a failure puts back what was there.
    private func savePicture(showing now: UIImage?, _ save: @escaping (AppModel, any Backend) async throws -> PhoneProfile) {
        let epoch = currentPairingEpoch
        guard !pictureChange.isSaving, let live = liveBackend(forPairing: epoch) else { return }
        pictureChange = .saving(now)
        Task {
            do {
                let saved = try await save(self, live)
                guard currentPairingEpoch == epoch else { return }
                receiveProfile(saved)
            } catch {
                guard currentPairingEpoch == epoch else { return }
                lastError = "Couldn't change your picture: \(error.localizedDescription)"
            }
            pictureChange = .none
        }
    }
}
