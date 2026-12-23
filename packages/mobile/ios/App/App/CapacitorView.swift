import SwiftUI
import Capacitor
import WebKit

struct CapacitorView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> KodyRootController {
        KodyRootController(content: KodyBridgeViewController())
    }

    func updateUIViewController(_ vc: KodyRootController, context: Context) {}
}

/// Ends the web view at the top of the keyboard, moving with it, so the page
/// just sees a shorter screen. The Keyboard plugin's own resizing can't: it
/// sets the frame of a view that SwiftUI lays out.
///
/// It also keeps the launch screen up until Kody's first page is there, so
/// opening the app never flashes an empty page.
final class KodyRootController: UIViewController {
    private let content: CAPBridgeViewController
    private let launch = UIImageView(image: UIImage(named: "KodyMark"))
    private var loading: NSKeyValueObservation?

    init(content: CAPBridgeViewController) {
        self.content = content
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("Not used from a storyboard") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(named: "LaunchBackground")
        addChild(content)
        content.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(content.view)
        view.keyboardLayoutGuide.usesBottomSafeArea = false
        NSLayoutConstraint.activate([
            content.view.topAnchor.constraint(equalTo: view.topAnchor),
            content.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            content.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            content.view.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
        ])
        content.didMove(toParent: self)
        coverUntilLoaded()
    }

    private func coverUntilLoaded() {
        launch.backgroundColor = UIColor(named: "LaunchBackground")
        launch.contentMode = .center
        launch.frame = view.bounds
        launch.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(launch)
        // Progress passes 0.5 once the page's HTML arrives, which is enough to
        // paint: Kody's pages come rendered from the server.
        loading = content.webView?.observe(\.estimatedProgress) { [weak self] webView, _ in
            guard webView.estimatedProgress >= 0.5 else { return }
            self?.uncover()
        }
        // A slow network still ends in a page or the offline screen.
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in self?.uncover() }
    }

    private func uncover() {
        guard loading != nil else { return }
        loading = nil
        UIView.animate(withDuration: 0.2, delay: 0.1) {
            self.launch.alpha = 0
        } completion: { _ in
            self.launch.removeFromSuperview()
        }
    }

    override var childForStatusBarStyle: UIViewController? { content }
    override var childForStatusBarHidden: UIViewController? { content }
}
