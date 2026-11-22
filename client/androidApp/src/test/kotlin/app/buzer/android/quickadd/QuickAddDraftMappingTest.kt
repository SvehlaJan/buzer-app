package app.buzer.android.quickadd

import app.buzer.android.ui.screens.addTaskCreateRequest
import app.buzer.android.ui.taskeditor.TaskEditorDraft
import app.buzer.android.ui.taskeditor.TaskEditorSchedule
import app.buzer.shared.model.ProjectCollaborator
import app.buzer.shared.model.ProjectItem
import app.buzer.shared.model.QuickAddAssignee
import app.buzer.shared.model.QuickAddDraft
import app.buzer.shared.model.RecurrenceKind
import app.buzer.shared.model.RecurrencePreset
import java.time.LocalDate
import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class QuickAddDraftMappingTest {
    private val zone = ZoneId.of("Europe/Prague")

    private val dentist = QuickAddDraft(
        title = "Call the dentist",
        dueDatetime = "2026-11-19T08:00:00.000Z",
        durationMinutes = 15,
        recurrencePreset = RecurrencePreset.never,
        projectId = "proj-personal",
        projectName = "Personal",
        assignee = null,
        timeZone = "Europe/Prague"
    )

    @Test
    fun draftMapsToTheEditorDraftInTheDeviceZone() {
        assertEquals(
            TaskEditorDraft(
                title = "Call the dentist",
                projectId = "proj-personal",
                schedule = TaskEditorSchedule(date = LocalDate.of(2026, 11, 19), hour = 9, minute = 0, durationMinutes = 15)
            ),
            dentist.toEditorDraft(zone)
        )
    }

    @Test
    fun recurringDelegatedDraftKeepsAssigneeAndRecurrence() {
        val draft = dentist.copy(
            recurrencePreset = RecurrencePreset.weekly,
            assignee = QuickAddAssignee(id = "petra", displayName = "Petra", isCurrentUser = false)
        )
        val editor = draft.toEditorDraft(zone)
        assertEquals(ProjectCollaborator(id = "petra", displayName = "Petra", isCurrentUser = false), editor.assignee)
        assertEquals(RecurrencePreset.weekly, editor.recurrencePreset)
        assertEquals(RecurrenceKind.supported, editor.recurrenceKind)
    }

    @Test
    fun unscheduledDraftHasAnEmptySchedule() {
        val draft = dentist.copy(dueDatetime = null, durationMinutes = null)
        assertEquals(TaskEditorSchedule(), draft.toEditorDraft(zone).schedule)
    }

    @Test
    fun createRequestMatchesTheAddTaskFormForTheSameFields() {
        val cases = listOf(
            dentist,
            dentist.copy(recurrencePreset = RecurrencePreset.weekly),
            dentist.copy(
                projectId = "proj-family",
                assignee = QuickAddAssignee(id = "petra", displayName = "Petra", isCurrentUser = false),
                dueDatetime = null,
                durationMinutes = null
            )
        )
        for (draft in cases) {
            val project = ProjectItem(
                id = draft.projectId!!,
                name = "Project",
                canAssignTasks = draft.assignee != null,
                shared = draft.assignee != null,
                isInboxProject = false
            )
            assertEquals(
                addTaskCreateRequest(draft.toEditorDraft(zone), project, emptyList(), zone),
                draft.toCreateTaskRequest(zone)
            )
        }
    }

    @Test
    fun draftWithoutProjectHasNoCreateRequest() {
        assertNull(dentist.copy(projectId = null).toCreateTaskRequest(zone))
    }

    @Test
    fun fallbackDraftUsesTheDictatedTextAsTitle() {
        assertEquals(
            QuickAddDraft(title = "Buy milk tomorrow", timeZone = "Europe/Prague"),
            fallbackDraft("  Buy milk tomorrow ", zone)
        )
    }
}
