package app.buzer.shared.model

import kotlinx.serialization.Serializable

@Serializable
data class QuickAddDraftRequest(
    val text: String,
    val timeZone: String
)

@Serializable
enum class QuickAddStatus { ready, review }

@Serializable
data class QuickAddAssignee(
    val id: String,
    val displayName: String,
    val isCurrentUser: Boolean
)

/** Best-guess task from one dictated sentence (`POST /quick-add/draft`). */
@Serializable
data class QuickAddDraft(
    val title: String,
    val dueDatetime: String? = null,
    val durationMinutes: Int? = null,
    val recurrencePreset: RecurrencePreset = RecurrencePreset.never,
    val projectId: String? = null,
    val projectName: String? = null,
    val assignee: QuickAddAssignee? = null,
    val timeZone: String
)

@Serializable
data class QuickAddDraftResponse(
    val status: QuickAddStatus,
    val draft: QuickAddDraft
)
