package app.buzer.android.quickadd

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import app.buzer.shared.model.QuickAddDraft
import app.buzer.shared.model.RecurrencePreset
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

@Composable
internal fun QuickAddScreen(
    state: QuickAddState,
    zoneId: ZoneId,
    onEvent: (QuickAddEvent) -> Unit
) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text("🎤 Quick add", style = MaterialTheme.typography.titleLarge)
        when (state) {
            is QuickAddState.Editing -> EditingContent(state.text, onEvent)
            is QuickAddState.Loading -> Busy("Drafting…")
            is QuickAddState.Countdown -> CountdownContent(state, zoneId, onEvent)
            is QuickAddState.Creating -> Busy("Creating…")
            QuickAddState.Created -> Text("Created", modifier = Modifier.testTag("quick_add_created"))
        }
    }
}

@Composable
private fun EditingContent(text: String, onEvent: (QuickAddEvent) -> Unit) {
    val focusRequester = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(Unit) {
        focusRequester.requestFocus()
        keyboard?.show()
    }
    OutlinedTextField(
        value = text,
        onValueChange = { onEvent(QuickAddEvent.TextChanged(it)) },
        modifier = Modifier.fillMaxWidth().focusRequester(focusRequester).testTag("quick_add_text"),
        placeholder = { Text("Dictate or type a task") },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
        keyboardActions = KeyboardActions(onSend = { onEvent(QuickAddEvent.Send) }),
        minLines = 2
    )
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        Button(
            onClick = { onEvent(QuickAddEvent.Send) },
            enabled = text.isNotBlank(),
            modifier = Modifier.testTag("quick_add_send")
        ) { Text("Send") }
    }
}

@Composable
private fun Busy(label: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        CircularProgressIndicator()
        Text(label)
    }
}

@Composable
private fun CountdownContent(state: QuickAddState.Countdown, zoneId: ZoneId, onEvent: (QuickAddEvent) -> Unit) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(state.draft.title, style = MaterialTheme.typography.titleMedium)
            summaryLines(state.draft, zoneId).forEach { Text(it, style = MaterialTheme.typography.bodyMedium) }
        }
    }
    Text("Creating in ${state.secondsLeft}…", modifier = Modifier.testTag("quick_add_countdown"))
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
        TextButton(onClick = { onEvent(QuickAddEvent.Edit) }, modifier = Modifier.testTag("quick_add_edit")) { Text("Edit") }
        TextButton(onClick = { onEvent(QuickAddEvent.Undo) }, modifier = Modifier.testTag("quick_add_undo")) { Text("Undo") }
    }
}

private val startFormatter = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)

private fun summaryLines(draft: QuickAddDraft, zoneId: ZoneId): List<String> = buildList {
    draft.dueDatetime?.let { add("Starts ${startFormatter.format(Instant.parse(it).atZone(zoneId))}") }
    draft.durationMinutes?.let { add("$it min") }
    if (draft.recurrencePreset != RecurrencePreset.never) add("Repeats ${draft.recurrencePreset.name}")
    draft.projectName?.let { add("Project: $it") }
    draft.assignee?.takeUnless { it.isCurrentUser }?.let { add("For ${it.displayName}") }
}
