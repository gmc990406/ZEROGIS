"""v3.4: layout-preserving themes, round Windows login and short original entrance."""
from pathlib import Path
import re
import unittest
ROOT=Path(__file__).resolve().parents[1]
def read(p):return (ROOT/p).read_text(encoding="utf-8-sig")

class ZEROGISV34ThemeContract(unittest.TestCase):
    def test_theme_palette_not_geometry(self):
        css=read("web/theme-day.css")
        self.assertNotRegex(css,r"(?<![\w-])(?:font-size|font-family|font-weight|line-height|height|width|padding|margin|grid-template-columns|border-radius)\s*:")
        self.assertIn('data-gw-theme="light"',css)
        self.assertIn('data-gw-theme="dark"',read("web/theme-night.css"))
        c=read("web/zerogis-theme-contract.css")
        self.assertIn("--zg-form-radius:12px",c)
        self.assertIn("font-family:var(--zg-ui-font)",c)
        self.assertIn(".account-button",c)
    def test_login_main_theme_shared(self):
        html=read("web/index.html")
        js=read("web/ui-governance-v13.js")
        self.assertIn('id="zg-login-theme-switch"',html)
        self.assertIn('id="gw-theme-switch"',html)
        self.assertIn('loginThemeSwitch.addEventListener("change"',js)
        self.assertIn('loginControl.value=choice',js)
        self.assertIn('localStorage.setItem("gw.ui.theme.v13"',js)
        self.assertIn('applyTheme();',js)
    def test_independent_entrance_with_real_plugin_progress_and_no_skip(self):
        html=read("web/index.html");entrance=read("web/zerogis-entrance.js")
        self.assertIn('id="zg-entrance"',html)
        self.assertNotIn('id="zg-entrance-skip"',html)
        self.assertIn('id="zg-entrance-plugin-count"',html)
        self.assertIn('introFinished',entrance)
        self.assertIn('prefers-reduced-motion: reduce',entrance)
        self.assertNotIn('e.key==="Escape"',entrance)
        self.assertIn('zg:plugin-progress',entrance)
        self.assertIn('readyForWorkspace',entrance)
        self.assertIn('window.ZGEntrance?.play()',read("web/app.js"))
        self.assertIn('window.ZGEntrance=Object.freeze',entrance)
        self.assertNotIn("dsh-startup-screen",entrance)
        self.assertIn('@media(prefers-reduced-motion:reduce)',read("web/zerogis-entrance.css"))
    def test_all_forms_round_native_login_and_web_forms(self):
        cs=read("desktop/MainWindow.xaml.cs")
        c=read("web/zerogis-theme-contract.css")
        self.assertIn('CreateRoundRectRgn',cs)
        self.assertIn('SetWindowRgn',cs)
        self.assertIn('DwmWindowCornerPreference = 33',cs)
        self.assertIn('bool login = !_workspaceAuthenticated',cs)
        self.assertIn('SetWindowRgn(hwnd, IntPtr.Zero, true)',cs)
        for form in ('.gw-dialog','.modal-box','.gw-diag-window','.gw-wait-window','.task-center','.popover'):
            self.assertIn(form,c)
        self.assertIn('border-radius:var(--zg-form-radius)!important',c)

if __name__=="__main__":
    unittest.main()
