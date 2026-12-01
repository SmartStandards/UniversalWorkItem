using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using System;
using System.Globalization;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;

#if NET5_0_OR_GREATER

namespace Collaboration.WorkTracking.Connectors {

	/// <summary>
	/// Will be thrown when the Azure DevOps REST API responds with a non-success status code.
	/// Derives from InvalidOperationException to stay compatible with callers catching the previous exception type.
	/// </summary>
	public sealed class AzureDevOpsApiException : InvalidOperationException {

		private readonly HttpStatusCode _StatusCode;
		private readonly string _HttpMethod;
		private readonly string _Url;
		private readonly string _ResponsePayload;

		/// <summary>
		/// Ctor.
		/// </summary>
		public AzureDevOpsApiException(string httpMethod, string url, HttpStatusCode statusCode, string reasonPhrase, string responsePayload)
			: base(BuildMessage(httpMethod, url, statusCode, reasonPhrase, responsePayload)) {

			_HttpMethod = httpMethod;
			_Url = url;
			_StatusCode = statusCode;
			_ResponsePayload = responsePayload;

		}

		/// <summary>
		/// The HTTP status code returned by Azure DevOps.
		/// </summary>
		public HttpStatusCode StatusCode {
			get {
				return _StatusCode;
			}
		}

		/// <summary>
		/// The HTTP method of the failed request.
		/// </summary>
		public string HttpMethod {
			get {
				return _HttpMethod;
			}
		}

		/// <summary>
		/// The url of the failed request.
		/// </summary>
		public string Url {
			get {
				return _Url;
			}
		}

		/// <summary>
		/// The raw response payload (usually a JSON error document).
		/// </summary>
		public string ResponsePayload {
			get {
				return _ResponsePayload;
			}
		}

		/// <summary>
		/// Builds a readable message which prefers the 'message' property of the Azure DevOps error document.
		/// </summary>
		private static string BuildMessage(string httpMethod, string url, HttpStatusCode statusCode, string reasonPhrase, string responsePayload) {

			string detail = responsePayload;

			if (!string.IsNullOrWhiteSpace(responsePayload)) {
				try {

					JObject error = JObject.Parse(responsePayload);
					string message = (string)error["message"];

					if (!string.IsNullOrWhiteSpace(message)) {
						detail = message;
					}

				}
				catch (JsonException) {
					// not a JSON error document - the raw payload is used
				}
			}

			return httpMethod + " " + url + " failed: " + ((int)statusCode).ToString(CultureInfo.InvariantCulture) + " " + reasonPhrase + " - " + detail;
		}

	}

	/// <summary>
	/// Simple synchronous HttpClient wrapper for Azure DevOps REST API using PAT.
	/// Transient failures (429 throttling and - for idempotent requests - 502/503/504) are retried a bounded number of times.
	/// </summary>
	internal sealed class AzureDevOpsClient : IDisposable {

		private const int _DefaultMaxRetries = 3;
		private static readonly TimeSpan _MaxRetryDelay = TimeSpan.FromSeconds(30);

		private readonly HttpClient _HttpClient;
		private readonly string _BaseUrl;
		private int _MaxRetries = _DefaultMaxRetries;
		private Action<TimeSpan> _Sleep = (delay) => Thread.Sleep(delay);

		/// <summary>
		/// Ctor.
		/// </summary>
		/// <param name="baseUrl">The organization url, e.g. 'https://dev.azure.com/MyOrg'.</param>
		/// <param name="personalAccessToken">The PAT used for basic authentication.</param>
		public AzureDevOpsClient(string baseUrl, string personalAccessToken) : this(baseUrl, personalAccessToken, new HttpClientHandler()) {
		}

		/// <summary>
		/// Ctor which allows to inject the HTTP message handler (e.g. for proxies or offline tests).
		/// </summary>
		public AzureDevOpsClient(string baseUrl, string personalAccessToken, HttpMessageHandler handler) {

			if (string.IsNullOrWhiteSpace(baseUrl)) {
				throw new ArgumentException("baseUrl must not be empty.", nameof(baseUrl));
			}

			if (string.IsNullOrWhiteSpace(personalAccessToken)) {
				throw new ArgumentException("personalAccessToken must not be empty.", nameof(personalAccessToken));
			}

			if (handler == null) {
				throw new ArgumentNullException(nameof(handler));
			}

			_BaseUrl = baseUrl.Trim().TrimEnd('/');

			_HttpClient = new HttpClient(handler);
			_HttpClient.Timeout = TimeSpan.FromSeconds(100);

			string patB64 = Convert.ToBase64String(Encoding.ASCII.GetBytes(":" + personalAccessToken));
			_HttpClient.DefaultRequestHeaders.Clear();
			_HttpClient.DefaultRequestHeaders.Add("Authorization", "Basic " + patB64);
			_HttpClient.DefaultRequestHeaders.Add("Accept", "application/json");

		}

		/// <summary>
		/// Maximum count of retries for transient failures (0 disables retries).
		/// </summary>
		public int MaxRetries {
			get {
				return _MaxRetries;
			}
			set {

				if (value < 0) {
					throw new ArgumentOutOfRangeException(nameof(value));
				}

				_MaxRetries = value;
			}
		}

		/// <summary>
		/// The delay strategy used between retries (replaceable for tests).
		/// </summary>
		internal Action<TimeSpan> Sleep {
			get {
				return _Sleep;
			}
			set {

				if (value == null) {
					throw new ArgumentNullException(nameof(value));
				}

				_Sleep = value;
			}
		}

		/// <summary>
		/// Builds a full API url for a project-scoped path.
		/// </summary>
		public string BuildProjectApiUrl(string project, string relative) {

			string projectSan = project.Trim().Trim('/').Trim();
			string relativeSan = relative.TrimStart('/');

			return _BaseUrl + "/" + Uri.EscapeDataString(projectSan) + "/_apis/" + relativeSan;
		}

		/// <summary>
		/// Builds a full API url for a team-scoped path (e.g. the Kanban boards of a team).
		/// </summary>
		public string BuildTeamApiUrl(string project, string team, string relative) {

			string projectSan = project.Trim().Trim('/').Trim();
			string teamSan = team.Trim();
			string relativeSan = relative.TrimStart('/');

			return _BaseUrl + "/" + Uri.EscapeDataString(projectSan) + "/" + Uri.EscapeDataString(teamSan) + "/_apis/" + relativeSan;
		}

		/// <summary>
		/// Builds an org-scoped API url.
		/// </summary>
		public string BuildOrgApiUrl(string relative) {

			string relativeSan = relative.TrimStart('/');

			return _BaseUrl + "/_apis/" + relativeSan;
		}

		/// <summary>
		/// Performs a GET and returns JSON.
		/// </summary>
		public JObject GetJson(string url) {

			JObject result = this.TryGetJson(url);

			if (result == null) {
				throw new AzureDevOpsApiException("GET", url, HttpStatusCode.NotFound, "Not Found", string.Empty);
			}

			return result;
		}

		/// <summary>
		/// Performs a GET and returns JSON, or null if the resource does not exist (404).
		/// </summary>
		public JObject TryGetJson(string url) {

			Func<HttpRequestMessage> createRequest = () => new HttpRequestMessage(HttpMethod.Get, url);

			using (HttpResponseMessage response = this.Send(createRequest, true)) {

				if (response.StatusCode == HttpStatusCode.NotFound) {
					return null;
				}

				return ReadJsonOrThrow(response, "GET", url);
			}

		}

		/// <summary>
		/// Performs a POST with JSON and returns JSON.
		/// </summary>
		/// <param name="url">The target url.</param>
		/// <param name="body">The body to serialize.</param>
		/// <param name="isIdempotent">True for read-only POST requests (like WIQL or batch reads), which may be retried on server errors.</param>
		public JObject PostJson(string url, object body, bool isIdempotent) {

			string json = JsonConvert.SerializeObject(body);

			Func<HttpRequestMessage> createRequest = () => {
				HttpRequestMessage request = new HttpRequestMessage(HttpMethod.Post, url);
				request.Content = new StringContent(json, Encoding.UTF8, "application/json");
				return request;
			};

			using (HttpResponseMessage response = this.Send(createRequest, isIdempotent)) {
				return ReadJsonOrThrow(response, "POST", url);
			}

		}

		/// <summary>
		/// Performs a PATCH (JSON Patch) and returns JSON.
		/// Only throttled (429) requests are retried, because these were not processed by the server.
		/// </summary>
		public JObject PatchJson(string url, JArray patchDoc) {

			string json = patchDoc.ToString(Formatting.None);

			Func<HttpRequestMessage> createRequest = () => {
				HttpRequestMessage request = new HttpRequestMessage(HttpMethod.Patch, url);
				request.Content = new StringContent(json, Encoding.UTF8, "application/json-patch+json");
				return request;
			};

			using (HttpResponseMessage response = this.Send(createRequest, false)) {
				return ReadJsonOrThrow(response, "PATCH", url);
			}

		}

		/// <summary>
		/// Performs a DELETE. Returns true if the resource was deleted and false if it did not exist (404).
		/// </summary>
		public bool Delete(string url) {

			Func<HttpRequestMessage> createRequest = () => new HttpRequestMessage(HttpMethod.Delete, url);

			using (HttpResponseMessage response = this.Send(createRequest, true)) {

				if (response.StatusCode == HttpStatusCode.NotFound) {
					return false;
				}

				if (response.IsSuccessStatusCode) {
					return true;
				}

				string payload = ReadPayload(response);
				throw new AzureDevOpsApiException("DELETE", url, response.StatusCode, response.ReasonPhrase, payload);
			}

		}

		/// <summary>
		/// Releases the underlying HttpClient (and handler).
		/// </summary>
		public void Dispose() {
			_HttpClient.Dispose();
		}

		/// <summary>
		/// Sends the request and retries transient failures. A new request message is created for every attempt.
		/// </summary>
		private HttpResponseMessage Send(Func<HttpRequestMessage> createRequest, bool isIdempotent) {

			int attempt = 0;

			while (true) {

				HttpResponseMessage response;

				using (HttpRequestMessage request = createRequest.Invoke()) {
					response = _HttpClient.Send(request);
				}

				if (attempt >= _MaxRetries || !IsTransient(response.StatusCode, isIdempotent)) {
					return response;
				}

				TimeSpan delay = GetRetryDelay(response, attempt);
				response.Dispose();

				_Sleep.Invoke(delay);
				attempt++;
			}

		}

		/// <summary>
		/// Determines whether a status code signals a transient failure which may be retried.
		/// </summary>
		internal static bool IsTransient(HttpStatusCode statusCode, bool isIdempotent) {

			if ((int)statusCode == 429) {
				return true;
			}

			if (!isIdempotent) {
				return false;
			}

			return statusCode == HttpStatusCode.BadGateway || statusCode == HttpStatusCode.ServiceUnavailable || statusCode == HttpStatusCode.GatewayTimeout;
		}

		/// <summary>
		/// Returns the delay requested by the server ('Retry-After') or an exponential backoff (1s, 2s, 4s, ...), capped at 30 seconds.
		/// </summary>
		internal static TimeSpan GetRetryDelay(HttpResponseMessage response, int attempt) {

			TimeSpan delay = TimeSpan.FromSeconds(Math.Pow(2, attempt));

			if (response.Headers.RetryAfter != null) {

				if (response.Headers.RetryAfter.Delta.HasValue) {
					delay = response.Headers.RetryAfter.Delta.Value;
				}
				else if (response.Headers.RetryAfter.Date.HasValue) {
					delay = response.Headers.RetryAfter.Date.Value - DateTimeOffset.UtcNow;
				}

			}

			if (delay < TimeSpan.Zero) {
				delay = TimeSpan.Zero;
			}

			if (delay > _MaxRetryDelay) {
				delay = _MaxRetryDelay;
			}

			return delay;
		}

		/// <summary>
		/// Parses the JSON response or throws an AzureDevOpsApiException for non-success status codes.
		/// </summary>
		private static JObject ReadJsonOrThrow(HttpResponseMessage response, string httpMethod, string url) {

			string payload = ReadPayload(response);

			if (!response.IsSuccessStatusCode) {
				throw new AzureDevOpsApiException(httpMethod, url, response.StatusCode, response.ReasonPhrase, payload);
			}

			if (string.IsNullOrWhiteSpace(payload)) {
				return new JObject();
			}

			return JObject.Parse(payload);
		}

		/// <summary>
		/// Reads the response payload synchronously.
		/// </summary>
		private static string ReadPayload(HttpResponseMessage response) {

			if (response.Content == null) {
				return string.Empty;
			}

			return response.Content.ReadAsStringAsync().GetAwaiter().GetResult();
		}

	}

}

#endif
