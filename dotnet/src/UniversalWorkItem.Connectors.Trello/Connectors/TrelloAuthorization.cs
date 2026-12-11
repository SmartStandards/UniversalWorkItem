using Newtonsoft.Json.Linq;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Text;

namespace Collaboration.WorkTracking.Connectors.Trello {

  /// <summary>
  /// Helpers for setting up the Trello credentials (API key + user token).
  /// </summary>
  /// <remarks>
  ///   Trello REST calls always need BOTH: the API key of a Power-Up (public, 'Trello Auth' tab of
  ///   https://trello.com/power-ups/admin) and a user token which was authorized FOR THIS KEY via
  ///   'https://trello.com/1/authorize?key=...'. Neither the 'Secret' of the Power-Up (only used for signing OAuth 1.0
  ///   requests) nor an Atlassian account API token (id.atlassian.com) can be used as token - Trello answers
  ///   '401 invalid app token' in this case.
  ///   See https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/
  /// </remarks>
  public static class TrelloAuthorization {

    public const string PowerUpAdminUrl = "https://trello.com/power-ups/admin";

    private const string _AuthorizeUrl = "https://trello.com/1/authorize";

    /// <summary>
    /// Builds the url of the Trello authorization page, on which the user grants access and receives the token.
    /// Without 'returnUrl' Trello shows the token (to be copied manually); with 'returnUrl' Trello redirects to it and
    /// appends '#token=...' - this only works if the origin of the url is listed within the 'Allowed origins' of the key.
    /// </summary>
    /// <param name="apiKey">The API key of the Power-Up.</param>
    /// <param name="applicationName">The name shown to the user on the authorization page and in the account settings.</param>
    /// <param name="write">Request 'read,write' instead of 'read' only.</param>
    /// <param name="returnUrl">Optional absolute http(s) url which receives the token as fragment.</param>
    public static string BuildAuthorizeUrl(string apiKey, string applicationName, bool write, string returnUrl) {

      if (string.IsNullOrWhiteSpace(apiKey)) {
        throw new ArgumentException("The Trello API key must be specified.", nameof(apiKey));
      }

      if (string.IsNullOrWhiteSpace(applicationName)) {
        applicationName = "UWI Board";
      }

      StringBuilder url = new StringBuilder(_AuthorizeUrl);
      url.Append("?expiration=never");
      url.Append("&scope=").Append(write ? "read,write" : "read");
      url.Append("&response_type=token");
      url.Append("&name=").Append(Uri.EscapeDataString(applicationName.Trim()));
      url.Append("&key=").Append(Uri.EscapeDataString(apiKey.Trim()));

      if (!string.IsNullOrWhiteSpace(returnUrl)) {

        Uri returnUri;

        if (!Uri.TryCreate(returnUrl.Trim(), UriKind.Absolute, out returnUri) || (returnUri.Scheme != Uri.UriSchemeHttps && returnUri.Scheme != Uri.UriSchemeHttp)) {
          throw new ArgumentException("The return url must be an absolute http(s) url.", nameof(returnUrl));
        }

        url.Append("&callback_method=fragment");
        url.Append("&return_url=").Append(Uri.EscapeDataString(returnUri.AbsoluteUri));
      }

      return url.ToString();
    }

    /// <summary>
    /// Verifies the given credentials (never throws for invalid credentials): returns the member, the accessible
    /// boards or - if the credentials do not work - a diagnosis with concrete hints.
    /// </summary>
    public static TrelloCredentialCheckResult CheckCredentials(string apiKey, string token) {

      TrelloCredentialCheckResult result = new TrelloCredentialCheckResult();
      string key = (apiKey ?? string.Empty).Trim();
      string userToken = (token ?? string.Empty).Trim();

      List<string> hints = new List<string>();
      AddFormatHints(key, userToken, hints);

      if (key.Length == 0 || userToken.Length == 0) {
        result.Message = (key.Length == 0) ? "The API key is missing." : "The token is missing - use 'Authorize at Trello' to get one.";
        result.Hints = hints.ToArray();
        return result;
      }

      try {

        using (TrelloClient client = new TrelloClient(key, userToken)) {

          JObject member = client.Get("members/me?fields=fullName,username") as JObject;
          result.MemberUserName = GetString(member, "username");
          result.MemberFullName = GetString(member, "fullName");

          Dictionary<string, string> workspaceNames = new Dictionary<string, string>(StringComparer.Ordinal);
          JArray workspaces = client.Get("members/me/organizations?fields=displayName") as JArray;

          if (workspaces != null) {
            foreach (JObject workspace in workspaces.OfType<JObject>()) {
              workspaceNames[GetString(workspace, "id")] = GetString(workspace, "displayName");
            }
          }

          List<TrelloBoardInfo> boards = new List<TrelloBoardInfo>();
          JArray boardArray = client.Get("members/me/boards?filter=open&fields=name,shortLink,url,idOrganization") as JArray;

          if (boardArray != null) {
            foreach (JObject board in boardArray.OfType<JObject>()) {

              TrelloBoardInfo info = new TrelloBoardInfo();
              info.Id = GetString(board, "id");
              info.ShortLink = GetString(board, "shortLink");
              info.Name = GetString(board, "name");
              info.Url = GetString(board, "url");

              string workspaceName;

              if (workspaceNames.TryGetValue(GetString(board, "idOrganization"), out workspaceName)) {
                info.WorkspaceName = workspaceName;
              }

              boards.Add(info);
            }
          }

          result.Boards = boards.OrderBy((board) => board.WorkspaceName, StringComparer.CurrentCultureIgnoreCase).ThenBy(
            (board) => board.Name, StringComparer.CurrentCultureIgnoreCase
          ).ToArray();

        }

        result.Success = true;
        result.Message = "Connected as " + result.MemberFullName + " (@" + result.MemberUserName + "), " + result.Boards.Length + " open boards.";
        result.Hints = new string[0];
        return result;
      }
      catch (TrelloApiException ex) {
        result.Message = "Trello request failed (" +((int)ex.StatusCode).ToString() + "): " + ex.TrelloMessage;
        AddErrorHints(ex, key, userToken, hints);
      }
      catch (System.Net.Http.HttpRequestException ex) {
        result.Message = "Trello is not reachable: " + ex.Message;
      }

      result.Hints = hints.Distinct().ToArray();
      return result;
    }

    private static void AddFormatHints(string key, string token, List<string> hints) {

      if (key.Length > 0 && !IsHex(key, 32)) {

        if (IsHex(key, 64)) {
          hints.Add(
            "The API key has 64 characters - this is most likely the 'Secret' of the Power-Up. Use the field 'API key' " +
            "(32 characters) of the 'Trello Auth' tab instead."
          );
        }
        else {
          hints.Add("An API key consists of 32 hexadecimal characters (field 'API key' on the 'Trello Auth' tab of the Power-Up).");
        }

      }

      if (token.StartsWith("ATATT", StringComparison.Ordinal)) {
        hints.Add(
          "The token starts with 'ATATT' - this is an Atlassian account API token (id.atlassian.com), which cannot be used " +
          "for the Trello REST API. Use 'Authorize at Trello' to get a Trello token for your API key."
        );
      }

      if (key.Length > 0 && string.Equals(key, token, StringComparison.OrdinalIgnoreCase)) {
        hints.Add("API key and token are identical - the token is a separate value which you get from 'Authorize at Trello'.");
      }

    }

    private static void AddErrorHints(TrelloApiException ex, string key, string token, List<string> hints) {

      string trelloMessage = (ex.TrelloMessage ?? string.Empty).ToLowerInvariant();

      if (trelloMessage.Contains("invalid key")) {
        hints.Add("Trello does not know the API key. Copy the 'API key' (32 characters) from the 'Trello Auth' tab of your Power-Up again.");
        return;
      }

      if (trelloMessage.Contains("invalid app token")) {
        hints.Add("The token was not issued for this API key. Trello tokens are bound to the key they were authorized for.");
        if (IsHex(token, 64)) {
          hints.Add(
            "If you copied the value 'Secret' of the Power-Up: it is NOT a token (it is only used to sign OAuth 1.0 requests " +
            "and not needed here)."
          );
        }
        hints.Add("Click 'Authorize at Trello', confirm with 'Allow' and paste the shown token (usually starting with 'ATTA').");
        return;
      }

      if (trelloMessage.Contains("expired token") || trelloMessage.Contains("invalid token")) {
        hints.Add(
          "The token is expired or was revoked (Trello > Settings > Applications). Click 'Authorize at Trello' to get a new one."
        );
        return;
      }

      if (ex.StatusCode == HttpStatusCode.Unauthorized) {
        hints.Add("Check API key and token or get a new token via 'Authorize at Trello'.");
      }

    }

    private static bool IsHex(string text, int length) {

      if (text == null || text.Length != length) {
        return false;
      }

      foreach (char character in text) {
        if (!Uri.IsHexDigit(character)) {
          return false;
        }
      }

      return true;
    }

    private static string GetString(JObject source, string propertyName) {

      if (source == null) {
        return string.Empty;
      }

      JToken value = source[propertyName];

      if (value == null || value.Type == JTokenType.Null) {
        return string.Empty;
      }

      return value.ToString();
    }

  }

  /// <summary>
  /// The result of <see cref="TrelloAuthorization.CheckCredentials"/>.
  /// </summary>
  public class TrelloCredentialCheckResult {

    private string _Message = string.Empty;
    private string[] _Hints = new string[0];
    private string _MemberUserName = string.Empty;
    private string _MemberFullName = string.Empty;
    private TrelloBoardInfo[] _Boards = new TrelloBoardInfo[0];

    /// <summary>
    /// True, if API key and token are valid.
    /// </summary>
    public bool Success { get; set; }

    /// <summary>
    /// Summary (success) or the error returned by Trello.
    /// </summary>
    public string Message {
      get {
        return _Message;
      }
      set {
        _Message = value ?? string.Empty;
      }
    }

    /// <summary>
    /// Concrete hints how to solve the problem (empty on success).
    /// </summary>
    public string[] Hints {
      get {
        return _Hints;
      }
      set {
        _Hints = value ?? new string[0];
      }
    }

    public string MemberUserName {
      get {
        return _MemberUserName;
      }
      set {
        _MemberUserName = value ?? string.Empty;
      }
    }

    public string MemberFullName {
      get {
        return _MemberFullName;
      }
      set {
        _MemberFullName = value ?? string.Empty;
      }
    }

    /// <summary>
    /// The open boards of the member (to choose the board of the connector).
    /// </summary>
    public TrelloBoardInfo[] Boards {
      get {
        return _Boards;
      }
      set {
        _Boards = value ?? new TrelloBoardInfo[0];
      }
    }

  }

  /// <summary>
  /// A Trello board which is accessible with the checked credentials.
  /// </summary>
  public class TrelloBoardInfo {

    public string Id { get; set; } = string.Empty;

    public string ShortLink { get; set; } = string.Empty;

    public string Name { get; set; } = string.Empty;

    public string Url { get; set; } = string.Empty;

    /// <summary>
    /// The display name of the workspace (empty for boards without workspace / of other workspaces).
    /// </summary>
    public string WorkspaceName { get; set; } = string.Empty;

  }

}
