package app.buzer.shared.api

import app.buzer.shared.model.QuickAddAssignee
import app.buzer.shared.model.QuickAddDraft
import app.buzer.shared.model.QuickAddDraftRequest
import app.buzer.shared.model.QuickAddDraftResponse
import app.buzer.shared.model.QuickAddStatus
import app.buzer.shared.model.RecurrencePreset
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import io.ktor.utils.io.ByteReadChannel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class BuzerApiClientQuickAddTest {
    private val jsonHeaders = headersOf(HttpHeaders.ContentType, listOf(ContentType.Application.Json.toString()))

    private fun client(engine: MockEngine, timeoutMillis: Long = 5_000) = BuzerApiClient(
        baseUrl = "https://backend.invalid",
        token = "test-token",
        httpClient = defaultHttpClient(token = "test-token", timeoutMillis = timeoutMillis, engine = engine),
        requestIdProvider = { "request-quick-add" }
    )

    @Test
    fun postsTheDictatedTextAndParsesAReadyDraft() = runBlocking {
        var sentBody = ""
        val engine = MockEngine { request ->
            assertEquals(HttpMethod.Post, request.method)
            assertEquals("/quick-add/draft", request.url.encodedPath)
            sentBody = (request.body as TextContent).text
            respond(
                content = ByteReadChannel(
                    """{"status":"ready","draft":{"title":"Call the dentist","dueDatetime":"2026-11-19T08:00:00.000Z",
                    "durationMinutes":15,"recurrencePreset":"never","projectId":"p1","projectName":"Personal",
                    "assignee":{"id":"u1","displayName":"Me","isCurrentUser":true},"timeZone":"Europe/Prague"}}"""
                ),
                headers = jsonHeaders
            )
        }

        val response = client(engine).quickAddDraft(QuickAddDraftRequest(text = "Call the dentist tomorrow at nine", timeZone = "Europe/Prague"))

        assertEquals("""{"text":"Call the dentist tomorrow at nine","timeZone":"Europe/Prague"}""", sentBody)
        assertEquals(
            QuickAddDraftResponse(
                status = QuickAddStatus.ready,
                draft = QuickAddDraft(
                    title = "Call the dentist",
                    dueDatetime = "2026-11-19T08:00:00.000Z",
                    durationMinutes = 15,
                    recurrencePreset = RecurrencePreset.never,
                    projectId = "p1",
                    projectName = "Personal",
                    assignee = QuickAddAssignee(id = "u1", displayName = "Me", isCurrentUser = true),
                    timeZone = "Europe/Prague"
                )
            ),
            response
        )
    }

    @Test
    fun parsesAReviewDraftWithNullFields() = runBlocking {
        val engine = MockEngine { _ ->
            respond(
                content = ByteReadChannel(
                    """{"status":"review","draft":{"title":"Uh, the thing","dueDatetime":null,"durationMinutes":null,
                    "recurrencePreset":"never","projectId":null,"projectName":null,"assignee":null,"timeZone":"Europe/Prague"}}"""
                ),
                headers = jsonHeaders
            )
        }

        val response = client(engine).quickAddDraft(QuickAddDraftRequest(text = "Uh, the thing", timeZone = "Europe/Prague"))

        assertEquals(QuickAddStatus.review, response.status)
        assertEquals(null, response.draft.projectId)
        assertEquals(null, response.draft.assignee)
    }

    @Test
    fun mapsA503ToBuzerApiException() = runBlocking {
        val engine = MockEngine { _ ->
            respond(
                content = ByteReadChannel("""{"code":"quick_add_unavailable","message":"Quick add is unavailable"}"""),
                status = HttpStatusCode.ServiceUnavailable,
                headers = jsonHeaders
            )
        }

        val error = assertFailsWith<BuzerApiException> {
            client(engine).quickAddDraft(QuickAddDraftRequest(text = "x", timeZone = "Europe/Prague"))
        }
        assertEquals(503, error.status)
        assertEquals("quick_add_unavailable", error.code)
    }

    @Test
    fun allowsSlowerResponsesThanTheDefaultTimeout() = runBlocking {
        val engine = MockEngine { _ ->
            delay(300)
            respond(
                content = ByteReadChannel(
                    """{"status":"review","draft":{"title":"x","dueDatetime":null,"durationMinutes":null,
                    "recurrencePreset":"never","projectId":null,"projectName":null,"assignee":null,"timeZone":"UTC"}}"""
                ),
                headers = jsonHeaders
            )
        }

        val response = client(engine, timeoutMillis = 50).quickAddDraft(QuickAddDraftRequest(text = "x", timeZone = "UTC"))

        assertEquals(QuickAddStatus.review, response.status)
    }
}
