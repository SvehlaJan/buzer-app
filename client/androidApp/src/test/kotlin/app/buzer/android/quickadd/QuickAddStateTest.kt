package app.buzer.android.quickadd

import app.buzer.android.enforcement.CoordinatorActionResult
import app.buzer.shared.model.QuickAddDraft
import app.buzer.shared.model.QuickAddDraftRequest
import app.buzer.shared.model.QuickAddDraftResponse
import app.buzer.shared.model.QuickAddStatus
import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals

class QuickAddStateTest {
    private val zone = ZoneId.of("Europe/Prague")
    private val text = "Call the dentist tomorrow at nine"
    private val draft = QuickAddDraft(
        title = "Call the dentist",
        dueDatetime = "2026-11-19T08:00:00.000Z",
        durationMinutes = 15,
        projectId = "proj-personal",
        projectName = "Personal",
        timeZone = "Europe/Prague"
    )

    private fun reduce(state: QuickAddState, event: QuickAddEvent) = reduceQuickAdd(state, event, zone)

    @Test
    fun sendRequestsADraftWithTheDeviceZone() {
        assertEquals(
            QuickAddState.Loading(text) to QuickAddEffect.RequestDraft(QuickAddDraftRequest(text, "Europe/Prague")),
            reduce(QuickAddState.Editing(text), QuickAddEvent.Send)
        )
    }

    @Test
    fun blankTextDoesNotSend() {
        assertEquals(QuickAddState.Editing("  ") to null, reduce(QuickAddState.Editing("  "), QuickAddEvent.Send))
    }

    @Test
    fun readyDraftStartsAFiveSecondCountdown() {
        val (state, effect) = reduce(QuickAddState.Loading(text), QuickAddEvent.DraftReceived(QuickAddDraftResponse(QuickAddStatus.ready, draft)))
        assertEquals(QuickAddState.Countdown(text, draft, secondsLeft = 5), state)
        assertEquals(null, effect)
    }

    @Test
    fun countdownTicksDownThenCreatesTheMappedRequest() {
        var state: QuickAddState = QuickAddState.Countdown(text, draft, secondsLeft = 5)
        repeat(4) { state = reduce(state, QuickAddEvent.Tick).first }
        assertEquals(QuickAddState.Countdown(text, draft, secondsLeft = 1), state)

        val (creating, effect) = reduce(state, QuickAddEvent.Tick)
        assertEquals(QuickAddState.Creating(text, draft), creating)
        assertEquals(QuickAddEffect.Create(draft.toCreateTaskRequest(zone)!!), effect)
    }

    @Test
    fun successfulCreateShowsCreatedAndFinishes() {
        assertEquals(
            QuickAddState.Created to QuickAddEffect.FinishSoon,
            reduce(QuickAddState.Creating(text, draft), QuickAddEvent.CreateFinished(CoordinatorActionResult.Success))
        )
    }

    @Test
    fun failedCreateOpensTheForm() {
        val result = CoordinatorActionResult.TransportFailure(isConnected = false, message = "offline")
        assertEquals(
            QuickAddState.Editing(text) to QuickAddEffect.OpenForm(draft),
            reduce(QuickAddState.Creating(text, draft), QuickAddEvent.CreateFinished(result))
        )
    }

    @Test
    fun undoKeepsTheTextAndSendsNothing() {
        assertEquals(QuickAddState.Editing(text) to null, reduce(QuickAddState.Countdown(text, draft, 3), QuickAddEvent.Undo))
    }

    @Test
    fun editOpensTheFormWithTheDraft() {
        assertEquals(
            QuickAddState.Editing(text) to QuickAddEffect.OpenForm(draft),
            reduce(QuickAddState.Countdown(text, draft, 3), QuickAddEvent.Edit)
        )
    }

    @Test
    fun ticksAfterUndoAreIgnored() {
        assertEquals(QuickAddState.Editing(text) to null, reduce(QuickAddState.Editing(text), QuickAddEvent.Tick))
    }

    @Test
    fun reviewDraftOpensTheForm() {
        assertEquals(
            QuickAddState.Editing(text) to QuickAddEffect.OpenForm(draft),
            reduce(QuickAddState.Loading(text), QuickAddEvent.DraftReceived(QuickAddDraftResponse(QuickAddStatus.review, draft)))
        )
    }

    @Test
    fun readyDraftWithoutProjectOpensTheForm() {
        val noProject = draft.copy(projectId = null)
        assertEquals(
            QuickAddState.Editing(text) to QuickAddEffect.OpenForm(noProject),
            reduce(QuickAddState.Loading(text), QuickAddEvent.DraftReceived(QuickAddDraftResponse(QuickAddStatus.ready, noProject)))
        )
    }

    @Test
    fun anyDraftFailureOpensTheFormWithTheTextAsTitle() {
        assertEquals(
            QuickAddState.Editing(text) to QuickAddEffect.OpenForm(fallbackDraft(text, zone)),
            reduce(QuickAddState.Loading(text), QuickAddEvent.DraftFailed)
        )
    }
}
