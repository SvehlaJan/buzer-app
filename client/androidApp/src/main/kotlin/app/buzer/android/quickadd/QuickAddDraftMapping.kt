package app.buzer.android.quickadd

import app.buzer.android.ui.screens.addTaskCreateRequest
import app.buzer.android.ui.taskeditor.TaskEditorDraft
import app.buzer.android.ui.taskeditor.TaskEditorSchedule
import app.buzer.shared.model.CreateTaskRequest
import app.buzer.shared.model.ProjectCollaborator
import app.buzer.shared.model.ProjectItem
import app.buzer.shared.model.QuickAddDraft
import app.buzer.shared.model.RecurrenceKind
import app.buzer.shared.model.RecurrencePreset
import java.time.Instant
import java.time.ZoneId

/** The add-task form's draft for a quick add draft, with the start shown in the device zone. */
internal fun QuickAddDraft.toEditorDraft(zoneId: ZoneId): TaskEditorDraft {
    val start = dueDatetime?.let { Instant.parse(it).atZone(zoneId) }
    val schedule = if (start == null) {
        TaskEditorSchedule()
    } else {
        TaskEditorSchedule(
            date = start.toLocalDate(),
            hour = start.hour,
            minute = start.minute,
            durationMinutes = durationMinutes
        )
    }
    return TaskEditorDraft(
        title = title,
        projectId = projectId,
        assignee = assignee?.let {
            ProjectCollaborator(id = it.id, displayName = it.displayName, isCurrentUser = it.isCurrentUser)
        },
        schedule = schedule,
        recurrencePreset = recurrencePreset,
        recurrenceKind = if (recurrencePreset == RecurrencePreset.never) RecurrenceKind.none else RecurrenceKind.supported
    )
}

/**
 * The create request for a ready draft, built exactly like the add-task form builds it. The backend
 * sends an assignee only for projects that can assign tasks. Null when the draft has no project.
 */
internal fun QuickAddDraft.toCreateTaskRequest(zoneId: ZoneId): CreateTaskRequest? {
    val projectId = projectId ?: return null
    val project = ProjectItem(
        id = projectId,
        name = projectName.orEmpty(),
        canAssignTasks = assignee != null,
        shared = assignee != null,
        isInboxProject = false
    )
    return addTaskCreateRequest(toEditorDraft(zoneId), project, emptyList(), zoneId)
}

/** Used when no draft came back: the dictated sentence becomes the title. */
internal fun fallbackDraft(text: String, zoneId: ZoneId): QuickAddDraft =
    QuickAddDraft(title = text.trim(), timeZone = zoneId.id)
