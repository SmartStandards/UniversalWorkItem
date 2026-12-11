using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using System;
using System.Net;
using System.Net.Http;
using System.Text;

namespace Collaboration.WorkTracking.Connectors.Trello {

  /// <summary>
  /// Minimal synchronous client for the Trello REST API (https://api.trello.com/1/).
  /// The credentials are sent via the 'Authorization' header (not as query parameters),
  /// so they never appear within request URLs or logs.
  /// </summary>
  internal class TrelloClient : IDisposable {

    private const string _BaseUrl = "https://api.trello.com/1/";

    private readonly HttpClient _HttpClient;

    public TrelloClient(string apiKey, string token) {

      if (string.IsNullOrWhiteSpace(apiKey)) {
        throw new ArgumentException("The Trello API key must be specified.", nameof(apiKey));
      }

      if (string.IsNullOrWhiteSpace(token)) {
        throw new ArgumentException("The Trello token must be specified.", nameof(token));
      }

#if !NET5_0_OR_GREATER
      ServicePointManager.SecurityProtocol = ServicePointManager.SecurityProtocol | SecurityProtocolType.Tls12;
#endif

      _HttpClient = new HttpClient();
      _HttpClient.BaseAddress = new Uri(_BaseUrl);
      _HttpClient.Timeout = TimeSpan.FromSeconds(60);
      _HttpClient.DefaultRequestHeaders.TryAddWithoutValidation("Accept", "application/json");
      _HttpClient.DefaultRequestHeaders.TryAddWithoutValidation(
        "Authorization", "OAuth oauth_consumer_key=\"" + apiKey.Trim() + "\", oauth_token=\"" + token.Trim() + "\""
      );

    }

    /// <summary>
    /// Executes a GET request and returns the parsed JSON (throws on any error).
    /// </summary>
    public JToken Get(string relativeUrl) {

      return this.Send(HttpMethod.Get, relativeUrl, null, false);

    }

    /// <summary>
    /// Executes a GET request; returns null if the resource does not exist (404).
    /// </summary>
    public JToken TryGet(string relativeUrl) {

      return this.Send(HttpMethod.Get, relativeUrl, null, true);

    }

    public JToken Post(string relativeUrl, JObject body) {

      return this.Send(HttpMethod.Post, relativeUrl, body, false);

    }

    public JToken Put(string relativeUrl, JObject body) {

      return this.Send(HttpMethod.Put, relativeUrl, body, false);

    }

    /// <summary>
    /// Executes a DELETE request; returns false if the resource does not exist (404).
    /// </summary>
    public bool TryDelete(string relativeUrl) {

      JToken result = this.Send(HttpMethod.Delete, relativeUrl, null, true);

      return (result != null);
    }

    private JToken Send(HttpMethod method, string relativeUrl, JObject body, bool returnNullIfNotFound) {

      using (HttpRequestMessage request = new HttpRequestMessage(method, relativeUrl)) {

        if (body != null) {
          request.Content = new StringContent(body.ToString(Formatting.None), Encoding.UTF8, "application/json");
        }

        using (HttpResponseMessage response = _HttpClient.SendAsync(request).ConfigureAwait(false).GetAwaiter().GetResult()) {

          string content = response.Content.ReadAsStringAsync().ConfigureAwait(false).GetAwaiter().GetResult();

          if (response.StatusCode == HttpStatusCode.NotFound && returnNullIfNotFound) {
            return null;
          }

          if (!response.IsSuccessStatusCode) {
            throw new TrelloApiException(response.StatusCode, response.ReasonPhrase, GetErrorMessage(content));
          }

          if (string.IsNullOrWhiteSpace(content)) {
            return new JObject();
          }

          return JToken.Parse(content);
        }

      }

    }

    private static string GetErrorMessage(string content) {

      if (string.IsNullOrWhiteSpace(content)) {
        return "(no details)";
      }

      try {

        JObject error = JToken.Parse(content) as JObject;

        if (error != null && error["message"] != null) {
          return error["message"].ToString();
        }

      }
      catch (JsonReaderException) {
        // Trello returns plain text for many errors (e.g. 'invalid key')
      }

      if (content.Length > 300) {
        return content.Substring(0, 300);
      }

      return content;
    }

    public void Dispose() {

      _HttpClient.Dispose();

    }

  }

  /// <summary>
  /// A failed Trello request (keeps the http status and the plain error message of Trello, e.g. 'invalid app token',
  /// so that callers can diagnose configuration problems).
  /// </summary>
  public class TrelloApiException : InvalidOperationException {

    private readonly HttpStatusCode _StatusCode;
    private readonly string _TrelloMessage;

    public TrelloApiException(HttpStatusCode statusCode, string reasonPhrase, string trelloMessage) : base(
      "Trello request failed (" + ((int)statusCode).ToString() + " " + reasonPhrase + "): " + trelloMessage + GetShortHint(trelloMessage)
    ) {
      _StatusCode = statusCode;
      _TrelloMessage = trelloMessage;
    }

    private static string GetShortHint(string trelloMessage) {

      string message = (trelloMessage ?? string.Empty).ToLowerInvariant();

      if (message.Contains("invalid app token")) {
        return " - the token was not authorized for this API key (e.g. the 'Secret' or an Atlassian API token was entered)." +
          " Use 'Authorize at Trello' in the connector configuration to get a matching token.";
      }

      if (message.Contains("invalid key")) {
        return " - the API key is wrong (see 'Trello Auth' tab of your Power-Up).";
      }

      if (message.Contains("invalid token") || message.Contains("expired token")) {
        return " - the token is expired or was revoked. Use 'Authorize at Trello' in the connector configuration to get a new one.";
      }

      return string.Empty;
    }

    public HttpStatusCode StatusCode {
      get {
        return _StatusCode;
      }
    }

    /// <summary>
    /// The error message returned by Trello (e.g. 'invalid key', 'invalid app token', 'invalid token').
    /// </summary>
    public string TrelloMessage {
      get {
        return _TrelloMessage;
      }
    }

  }

}
