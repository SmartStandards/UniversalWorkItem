using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;

#nullable disable

namespace Collaboration.WorkTracking.Connectors.AzureDevOps {

  /// <summary>
  /// Fake HTTP handler which records all requests and answers with queued (or computed) responses.
  /// </summary>
  internal sealed class FakeAzureDevOpsHandler : HttpMessageHandler {

    private readonly Queue<Func<HttpRequestMessage, HttpResponseMessage>> _Responses = new Queue<Func<HttpRequestMessage, HttpResponseMessage>>();
    private readonly List<RecordedRequest> _Requests = new List<RecordedRequest>();
    private Func<HttpRequestMessage, HttpResponseMessage> _Fallback = null;

    public List<RecordedRequest> Requests {
      get {
        return _Requests;
      }
    }

    /// <summary>
    /// Used when the queue is empty (e.g. a router answering by url).
    /// </summary>
    public Func<HttpRequestMessage, HttpResponseMessage> Fallback {
      get {
        return _Fallback;
      }
      set {
        _Fallback = value;
      }
    }

    /// <summary>
    /// Enqueues a response with the given status and body.
    /// </summary>
    public void Enqueue(HttpStatusCode statusCode, string body) {
      _Responses.Enqueue((request) => CreateResponse(statusCode, body));
    }

    /// <summary>
    /// Enqueues a computed response.
    /// </summary>
    public void Enqueue(Func<HttpRequestMessage, HttpResponseMessage> responder) {
      _Responses.Enqueue(responder);
    }

    /// <summary>
    /// Creates a JSON response.
    /// </summary>
    public static HttpResponseMessage CreateResponse(HttpStatusCode statusCode, string body) {

      HttpResponseMessage response = new HttpResponseMessage(statusCode);

      if (body != null) {
        response.Content = new StringContent(body, Encoding.UTF8, "application/json");
      }

      return response;
    }

    protected override HttpResponseMessage Send(HttpRequestMessage request, CancellationToken cancellationToken) {

      string body = null;

      if (request.Content != null) {
        body = request.Content.ReadAsStringAsync().GetAwaiter().GetResult();
      }

      string authorization = null;

      if (request.Headers.Authorization != null) {
        authorization = request.Headers.Authorization.ToString();
      }

      string contentType = null;

      if (request.Content != null && request.Content.Headers.ContentType != null) {
        contentType = request.Content.Headers.ContentType.MediaType;
      }

      _Requests.Add(new RecordedRequest(request.Method.Method, request.RequestUri.ToString(), body, authorization, contentType));

      if (_Responses.Count > 0) {
        return _Responses.Dequeue().Invoke(request);
      }

      if (_Fallback != null) {
        return _Fallback.Invoke(request);
      }

      throw new InvalidOperationException("No response queued for " + request.Method + " " + request.RequestUri);
    }

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) {
      return Task.FromResult(this.Send(request, cancellationToken));
    }

  }

  /// <summary>
  /// A request captured by the FakeAzureDevOpsHandler.
  /// </summary>
  internal sealed class RecordedRequest {

    private readonly string _Method;
    private readonly string _Url;
    private readonly string _Body;
    private readonly string _Authorization;
    private readonly string _ContentType;

    public RecordedRequest(string method, string url, string body, string authorization, string contentType) {
      _Method = method;
      _Url = url;
      _Body = body;
      _Authorization = authorization;
      _ContentType = contentType;
    }

    public string Method {
      get {
        return _Method;
      }
    }

    public string Url {
      get {
        return _Url;
      }
    }

    public string Body {
      get {
        return _Body;
      }
    }

    public string Authorization {
      get {
        return _Authorization;
      }
    }

    public string ContentType {
      get {
        return _ContentType;
      }
    }

  }

  /// <summary>
  /// Offline tests for the hardened AzureDevOpsClient (auth, urls, errors, retries).
  /// </summary>
  [TestClass]
  public class AzureDevOpsClientTests {

    private const string _BaseUrl = "https://dev.azure.com/org/";

    /// <summary>
    /// Creates a client with the fake handler and a no-op sleep which records the delays.
    /// </summary>
    private static AzureDevOpsClient CreateClient(FakeAzureDevOpsHandler handler, List<TimeSpan> delays) {

      AzureDevOpsClient client = new AzureDevOpsClient(_BaseUrl, "secret-pat", handler);
      client.Sleep = (delay) => delays.Add(delay);

      return client;
    }

    [TestMethod]
    public void Ctor_InvalidArguments_Throw() {

      Assert.ThrowsExactly<ArgumentException>(() => new AzureDevOpsClient(" ", "pat", new FakeAzureDevOpsHandler()));
      Assert.ThrowsExactly<ArgumentException>(() => new AzureDevOpsClient(_BaseUrl, "", new FakeAzureDevOpsHandler()));
      Assert.ThrowsExactly<ArgumentNullException>(() => new AzureDevOpsClient(_BaseUrl, "pat", null));

    }

    [TestMethod]
    public void BuildUrls_TrimSlashesAndEscapeProject() {

      using (AzureDevOpsClient client = new AzureDevOpsClient(_BaseUrl, "pat", new FakeAzureDevOpsHandler())) {

        Assert.AreEqual("https://dev.azure.com/org/_apis/wit/fields", client.BuildOrgApiUrl("/wit/fields"));
        Assert.AreEqual("https://dev.azure.com/org/My%20Project/_apis/wit/wiql", client.BuildProjectApiUrl("/My Project/", "wit/wiql"));

      }

    }

    [TestMethod]
    public void GetJson_SendsBasicAuthWithPat() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.OK, "{\"id\":1}");

      using (AzureDevOpsClient client = CreateClient(handler, new List<TimeSpan>())) {

        JObject result = client.GetJson("https://dev.azure.com/org/_apis/x");

        Assert.AreEqual(1, (int)result["id"]);

      }

      string expected = "Basic " + Convert.ToBase64String(Encoding.ASCII.GetBytes(":secret-pat"));

      Assert.AreEqual(1, handler.Requests.Count);
      Assert.AreEqual("GET", handler.Requests[0].Method);
      Assert.AreEqual(expected, handler.Requests[0].Authorization);

    }

    [TestMethod]
    public void GetJson_NotFound_ThrowsStructuredException() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.NotFound, "{\"message\":\"gone\"}");

      using (AzureDevOpsClient client = CreateClient(handler, new List<TimeSpan>())) {

        AzureDevOpsApiException ex = Assert.ThrowsExactly<AzureDevOpsApiException>(() => client.GetJson("https://x/_apis/y"));

        Assert.AreEqual(HttpStatusCode.NotFound, ex.StatusCode);

      }

    }

    [TestMethod]
    public void TryGetJson_NotFound_ReturnsNull() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.NotFound, "{}");

      using (AzureDevOpsClient client = CreateClient(handler, new List<TimeSpan>())) {

        Assert.IsNull(client.TryGetJson("https://x/_apis/y"));

      }

    }

    [TestMethod]
    public void ErrorResponse_ExposesStatusPayloadAndAdoMessage() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.BadRequest, "{\"message\":\"TF51005: The query references a field that does not exist.\"}");

      using (AzureDevOpsClient client = CreateClient(handler, new List<TimeSpan>())) {

        AzureDevOpsApiException ex = Assert.ThrowsExactly<AzureDevOpsApiException>(
          () => client.PostJson("https://x/_apis/wiql", new JObject(), true)
        );

        Assert.AreEqual(HttpStatusCode.BadRequest, ex.StatusCode);
        Assert.AreEqual("POST", ex.HttpMethod);
        Assert.AreEqual("https://x/_apis/wiql", ex.Url);
        Assert.Contains("TF51005", ex.Message);
        Assert.Contains("TF51005", ex.ResponsePayload);
        Assert.IsInstanceOfType<InvalidOperationException>(ex);

      }

    }

    [TestMethod]
    public void ErrorResponse_DoesNotLeakPat() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.Unauthorized, "denied");

      using (AzureDevOpsClient client = CreateClient(handler, new List<TimeSpan>())) {

        AzureDevOpsApiException ex = Assert.ThrowsExactly<AzureDevOpsApiException>(() => client.GetJson("https://x/_apis/y"));

        Assert.DoesNotContain("secret-pat", ex.Message);
        Assert.Contains("denied", ex.Message);

      }

    }

    [TestMethod]
    public void PostJson_SerializesBodyAsJson() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.OK, "{\"workItems\":[]}");

      using (AzureDevOpsClient client = CreateClient(handler, new List<TimeSpan>())) {

        client.PostJson("https://x/_apis/wiql", new JObject { ["query"] = "SELECT" }, true);

      }

      Assert.AreEqual("application/json", handler.Requests[0].ContentType);
      Assert.AreEqual("SELECT", (string)JObject.Parse(handler.Requests[0].Body)["query"]);

    }

    [TestMethod]
    public void PatchJson_UsesJsonPatchContentType() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.OK, "{\"id\":5}");

      using (AzureDevOpsClient client = CreateClient(handler, new List<TimeSpan>())) {

        JArray patch = new JArray(new JObject { ["op"] = "add", ["path"] = "/fields/System.Title", ["value"] = "t" });
        JObject result = client.PatchJson("https://x/_apis/wit/workitems/5", patch);

        Assert.AreEqual(5, (int)result["id"]);

      }

      Assert.AreEqual("PATCH", handler.Requests[0].Method);
      Assert.AreEqual("application/json-patch+json", handler.Requests[0].ContentType);

    }

    [TestMethod]
    public void EmptySuccessPayload_ReturnsEmptyObject() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.OK, "");

      using (AzureDevOpsClient client = CreateClient(handler, new List<TimeSpan>())) {

        Assert.AreEqual(0, client.GetJson("https://x/_apis/y").Count);

      }

    }

    [TestMethod]
    public void Throttling_IsRetriedWithRetryAfterAndBodyIsResent() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();

      handler.Enqueue((request) => {
        HttpResponseMessage response = FakeAzureDevOpsHandler.CreateResponse((HttpStatusCode)429, "{}");
        response.Headers.RetryAfter = new RetryConditionHeaderValue(TimeSpan.FromSeconds(7));
        return response;
      });
      handler.Enqueue(HttpStatusCode.OK, "{\"id\":9}");

      List<TimeSpan> delays = new List<TimeSpan>();

      using (AzureDevOpsClient client = CreateClient(handler, delays)) {

        JArray patch = new JArray(new JObject { ["op"] = "add", ["path"] = "/fields/System.Title", ["value"] = "t" });
        JObject result = client.PatchJson("https://x/_apis/wit/workitems/9", patch);

        Assert.AreEqual(9, (int)result["id"]);

      }

      Assert.AreEqual(2, handler.Requests.Count);
      Assert.AreEqual(handler.Requests[0].Body, handler.Requests[1].Body);
      Assert.AreEqual(1, delays.Count);
      Assert.AreEqual(TimeSpan.FromSeconds(7), delays[0]);

    }

    [TestMethod]
    public void ServiceUnavailable_IsRetriedForIdempotentRequestsWithBackoff() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.ServiceUnavailable, "{}");
      handler.Enqueue(HttpStatusCode.GatewayTimeout, "{}");
      handler.Enqueue(HttpStatusCode.OK, "{\"workItems\":[]}");

      List<TimeSpan> delays = new List<TimeSpan>();

      using (AzureDevOpsClient client = CreateClient(handler, delays)) {

        client.PostJson("https://x/_apis/wiql", new JObject(), true);

      }

      Assert.AreEqual(3, handler.Requests.Count);
      CollectionAssert.AreEqual(new TimeSpan[] { TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(2) }, delays);

    }

    [TestMethod]
    public void ServiceUnavailable_IsNotRetriedForNonIdempotentRequests() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.ServiceUnavailable, "{}");

      List<TimeSpan> delays = new List<TimeSpan>();

      using (AzureDevOpsClient client = CreateClient(handler, delays)) {

        Assert.ThrowsExactly<AzureDevOpsApiException>(() => client.PatchJson("https://x/_apis/wit/workitems/1", new JArray()));

      }

      Assert.AreEqual(1, handler.Requests.Count);
      Assert.AreEqual(0, delays.Count);

    }

    [TestMethod]
    public void Retries_AreBounded() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Fallback = (request) => FakeAzureDevOpsHandler.CreateResponse((HttpStatusCode)429, "{\"message\":\"throttled\"}");

      List<TimeSpan> delays = new List<TimeSpan>();

      using (AzureDevOpsClient client = CreateClient(handler, delays)) {

        client.MaxRetries = 2;

        AzureDevOpsApiException ex = Assert.ThrowsExactly<AzureDevOpsApiException>(() => client.GetJson("https://x/_apis/y"));

        Assert.AreEqual(429, (int)ex.StatusCode);

      }

      Assert.AreEqual(3, handler.Requests.Count);
      Assert.AreEqual(2, delays.Count);

    }

    [TestMethod]
    public void MaxRetries_Negative_Throws() {

      using (AzureDevOpsClient client = new AzureDevOpsClient(_BaseUrl, "pat", new FakeAzureDevOpsHandler())) {

        Assert.ThrowsExactly<ArgumentOutOfRangeException>(() => client.MaxRetries = -1);

      }

    }

    [TestMethod]
    public void ClientErrors_AreNotRetried() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.InternalServerError, "{}");

      List<TimeSpan> delays = new List<TimeSpan>();

      using (AzureDevOpsClient client = CreateClient(handler, delays)) {

        Assert.ThrowsExactly<AzureDevOpsApiException>(() => client.GetJson("https://x/_apis/y"));

      }

      Assert.AreEqual(1, handler.Requests.Count);

    }

    [TestMethod]
    public void Delete_ReturnsTrueOnSuccessAndFalseOnNotFound() {

      FakeAzureDevOpsHandler handler = new FakeAzureDevOpsHandler();
      handler.Enqueue(HttpStatusCode.OK, "{}");
      handler.Enqueue(HttpStatusCode.NotFound, "{}");
      handler.Enqueue(HttpStatusCode.Forbidden, "{\"message\":\"no permission\"}");

      using (AzureDevOpsClient client = CreateClient(handler, new List<TimeSpan>())) {

        Assert.IsTrue(client.Delete("https://x/_apis/wit/workitems/1"));
        Assert.IsFalse(client.Delete("https://x/_apis/wit/workitems/2"));

        AzureDevOpsApiException ex = Assert.ThrowsExactly<AzureDevOpsApiException>(() => client.Delete("https://x/_apis/wit/workitems/3"));

        Assert.AreEqual(HttpStatusCode.Forbidden, ex.StatusCode);
        Assert.Contains("no permission", ex.Message);

      }

    }

    [TestMethod]
    public void IsTransient_ClassifiesStatusCodes() {

      Assert.IsTrue(AzureDevOpsClient.IsTransient((HttpStatusCode)429, false));
      Assert.IsTrue(AzureDevOpsClient.IsTransient(HttpStatusCode.BadGateway, true));
      Assert.IsFalse(AzureDevOpsClient.IsTransient(HttpStatusCode.BadGateway, false));
      Assert.IsFalse(AzureDevOpsClient.IsTransient(HttpStatusCode.InternalServerError, true));
      Assert.IsFalse(AzureDevOpsClient.IsTransient(HttpStatusCode.BadRequest, true));
      Assert.IsFalse(AzureDevOpsClient.IsTransient(HttpStatusCode.OK, true));

    }

    [TestMethod]
    public void GetRetryDelay_IsCappedAndExponential() {

      using (HttpResponseMessage response = new HttpResponseMessage((HttpStatusCode)429)) {

        Assert.AreEqual(TimeSpan.FromSeconds(1), AzureDevOpsClient.GetRetryDelay(response, 0));
        Assert.AreEqual(TimeSpan.FromSeconds(4), AzureDevOpsClient.GetRetryDelay(response, 2));
        Assert.AreEqual(TimeSpan.FromSeconds(30), AzureDevOpsClient.GetRetryDelay(response, 10));

        response.Headers.RetryAfter = new RetryConditionHeaderValue(TimeSpan.FromMinutes(5));

        Assert.AreEqual(TimeSpan.FromSeconds(30), AzureDevOpsClient.GetRetryDelay(response, 0));

      }

    }

  }

}
