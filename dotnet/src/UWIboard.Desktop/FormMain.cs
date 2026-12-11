using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;

namespace Collaboration.WorkTracking.UWIboard {

  /// <summary>
  /// Main window which only contains the WebView2 control.
  /// </summary>
  public class FormMain : Form {

    private readonly WebView2 _WebView;

    public FormMain() {

      _WebView = new WebView2();
      _WebView.Dock = DockStyle.Fill;
      _WebView.DefaultBackgroundColor = Color.White;

      this.Text = "UWI Board";
      this.ClientSize = new Size(1280, 800);
      this.MinimumSize = new Size(640, 400);
      this.StartPosition = FormStartPosition.CenterScreen;
      this.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);

      this.Controls.Add(_WebView);

      this.Load += this.OnFormLoad;
      _WebView.CoreWebView2InitializationCompleted += this.OnWebViewInitialized;

    }

    private void OnWebViewInitialized(object sender, CoreWebView2InitializationCompletedEventArgs e) {

      if (e.IsSuccess) {
        _WebView.CoreWebView2.NavigationStarting += this.OnNavigationStarting;
      }

    }

    /// <summary>
    /// External pages (e.g. the Trello authorization page or links within card descriptions) are opened in the default
    /// browser of the user - the board itself is served under the custom scheme of the in-memory engine.
    /// </summary>
    private void OnNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e) {

      Uri target;

      if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out target)) {
        return;
      }

      if (target.Scheme != Uri.UriSchemeHttp && target.Scheme != Uri.UriSchemeHttps) {
        return;
      }

      e.Cancel = true;

      try {
        ProcessStartInfo startInfo = new ProcessStartInfo(target.AbsoluteUri);
        startInfo.UseShellExecute = true;
        Process.Start(startInfo);
      }
      catch (Win32Exception ex) {
        MessageBox.Show(this, "The page could not be opened:\r\n" + target.AbsoluteUri + "\r\n\r\n" + ex.Message, this.Text);
      }

    }

    /// <summary>
    /// Attaches the WebView2 control to the in-memory ASP.NET Core engine.
    /// </summary>
    private void OnFormLoad(object sender, EventArgs e) {

      Program.AspApplication.Attach(_WebView, Program.MountPath);

    }

  }

}
