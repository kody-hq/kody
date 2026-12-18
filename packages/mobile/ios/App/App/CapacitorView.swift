import SwiftUI
import Capacitor

struct CapacitorView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> KodyBridgeViewController {
        KodyBridgeViewController()
    }

    func updateUIViewController(_ vc: KodyBridgeViewController, context: Context) {}
}
