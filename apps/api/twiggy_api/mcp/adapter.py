"""
Adapter between Django HttpRequest/Response and web-standard Request/Response
for the MCP Streamable HTTP transport.
"""

from django.http import HttpRequest, HttpResponse, StreamingHttpResponse
from mcp.server.streamable_http import StreamableHTTPServerTransport


def django_request_to_web_request(request: HttpRequest):
    """Convert Django HttpRequest to a web-standard Request for MCP transport"""
    # Read the body
    body = request.body

    # Build headers
    headers = {}
    for key, value in request.headers.items():
        headers[key] = value

    # Add query string to URL
    url = request.build_absolute_uri()
    if request.META.get("QUERY_STRING"):
        url += "?" + request.META["QUERY_STRING"]

    # Create a simple web-standard Request-like object
    # The MCP SDK's StreamableHTTPServerTransport expects a Request object
    # with method, url, headers, and body
    class WebRequest:
        def __init__(self, method, url, headers, body):
            self.method = method
            self.url = url
            self.headers = headers
            self._body = body

        async def body(self):
            return self._body

    return WebRequest(request.method, url, headers, body)


def web_response_to_django_response(web_response):
    """Convert web-standard Response to Django HttpResponse"""
    # The MCP SDK returns a Response object with status, headers, and body
    content = web_response.body if hasattr(web_response, 'body') else b""
    if isinstance(content, str):
        content = content.encode()

    response = HttpResponse(content, status=web_response.status)

    for key, value in web_response.headers.items():
        response[key] = value

    return response
