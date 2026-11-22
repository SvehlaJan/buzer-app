package app.buzer.android.quickadd

import app.buzer.android.enforcement.CoordinatorActionResult
import app.buzer.shared.model.CreateTaskRequest
import app.buzer.shared.model.QuickAddDraft
import app.buzer.shared.model.QuickAddDraftRequest
import app.buzer.shared.model.QuickAddDraftResponse
import app.buzer.shared.model.QuickAddStatus
import java.time.ZoneId

internal const val QUICK_ADD_COUNTDOWN_SECONDS = 5

internal sealed interface QuickAddState {
    data class Editing(val text: String) : QuickAddState
    data class Loading(val text: String) : QuickAddState
    data class Countdown(val text: String, val draft: QuickAddDraft, val secondsLeft: Int) : QuickAddState
    data class Creating(val text: String, val draft: QuickAddDraft) : QuickAddState
    data object Created : QuickAddState
}

internal sealed interface QuickAddEvent {
    data class TextChanged(val text: String) : QuickAddEvent
    data object Send : QuickAddEvent
    data class DraftReceived(val response: QuickAddDraftResponse) : QuickAddEvent
    data object DraftFailed : QuickAddEvent
    data object Tick : QuickAddEvent
    data object Undo : QuickAddEvent
    data object Edit : QuickAddEvent
    data class CreateFinished(val result: CoordinatorActionResult) : QuickAddEvent
}

internal sealed interface QuickAddEffect {
    data class RequestDraft(val request: QuickAddDraftRequest) : QuickAddEffect
    data class Create(val request: CreateTaskRequest) : QuickAddEffect
    data class OpenForm(val draft: QuickAddDraft) : QuickAddEffect
    data object FinishSoon : QuickAddEffect
}

/** Pure quick add state machine. Two outcomes: a ready draft counts down and creates; anything else opens the form. */
internal fun reduceQuickAdd(
    state: QuickAddState,
    event: QuickAddEvent,
    zoneId: ZoneId
): Pair<QuickAddState, QuickAddEffect?> = when (event) {
    is QuickAddEvent.TextChanged ->
        if (state is QuickAddState.Editing) QuickAddState.Editing(event.text) to null else state to null

    QuickAddEvent.Send ->
        if (state is QuickAddState.Editing && state.text.isNotBlank()) {
            QuickAddState.Loading(state.text) to
                QuickAddEffect.RequestDraft(QuickAddDraftRequest(text = state.text.trim(), timeZone = zoneId.id))
        } else {
            state to null
        }

    is QuickAddEvent.DraftReceived -> {
        if (state !is QuickAddState.Loading) {
            state to null
        } else {
            val draft = event.response.draft
            val ready = event.response.status == QuickAddStatus.ready && draft.toCreateTaskRequest(zoneId) != null
            if (ready) {
                QuickAddState.Countdown(state.text, draft, QUICK_ADD_COUNTDOWN_SECONDS) to null
            } else {
                QuickAddState.Editing(state.text) to QuickAddEffect.OpenForm(draft)
            }
        }
    }

    QuickAddEvent.DraftFailed ->
        if (state is QuickAddState.Loading) {
            QuickAddState.Editing(state.text) to QuickAddEffect.OpenForm(fallbackDraft(state.text, zoneId))
        } else {
            state to null
        }

    QuickAddEvent.Tick -> when {
        state !is QuickAddState.Countdown -> state to null
        state.secondsLeft > 1 -> state.copy(secondsLeft = state.secondsLeft - 1) to null
        else -> QuickAddState.Creating(state.text, state.draft) to
            QuickAddEffect.Create(requireNotNull(state.draft.toCreateTaskRequest(zoneId)))
    }

    QuickAddEvent.Undo ->
        if (state is QuickAddState.Countdown) QuickAddState.Editing(state.text) to null else state to null

    QuickAddEvent.Edit ->
        if (state is QuickAddState.Countdown) {
            QuickAddState.Editing(state.text) to QuickAddEffect.OpenForm(state.draft)
        } else {
            state to null
        }

    is QuickAddEvent.CreateFinished -> when {
        state !is QuickAddState.Creating -> state to null
        event.result == CoordinatorActionResult.Success -> QuickAddState.Created to QuickAddEffect.FinishSoon
        else -> QuickAddState.Editing(state.text) to QuickAddEffect.OpenForm(state.draft)
    }
}
