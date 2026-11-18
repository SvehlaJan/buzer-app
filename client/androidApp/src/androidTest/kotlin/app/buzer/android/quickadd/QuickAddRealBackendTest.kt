package app.buzer.android.quickadd

import android.app.AlarmManager
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import android.os.SystemClock
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.buzer.android.blockers.FakeBackendClient
import app.buzer.android.morningreview.MorningReviewLocalState
import app.buzer.android.morningreview.MorningReviewLocalStateStore
import app.buzer.android.morningreview.MorningReviewRuntimeClock
import app.buzer.android.readiness.ReadinessDeviceController
import app.buzer.android.tasks.AddTaskDependencies
import java.io.File
import java.lang.reflect.Modifier
import java.time.LocalDate
import java.time.ZoneId
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Voice quick add against backend/test/e2eServer.ts keyword fakes (never calls Google). */
@RunWith(AndroidJUnit4::class)
class QuickAddRealBackendTest {
    @get:Rule
    val composeRule = createEmptyComposeRule()

    private val backend = FakeBackendClient()
    private val readinessDeviceController = ReadinessDeviceController()

    @Test
    fun readyDraftCountsDownAndCreatesTheTask() {
        resetTestState()
        val scenario = ActivityScenario.launch(QuickAddActivity::class.java)
        try {
            dictate("Call the dentist tomorrow at nine")
            waitForText("Creating in")
            waitForRecordedCall("/tasks")
            // The short call log keeps only action metadata; the full log carries the payload.
            val fullCalls = backend.fullCalls()
            listOf("\"title\":\"Call the dentist\"", "\"projectId\":\"project-personal\"", "\"durationMinutes\":15")
                .forEach { fragment ->
                    check(fullCalls.contains(fragment)) { "Expected $fragment in create payload. Full calls: $fullCalls" }
                }
        } finally {
            scenario.close()
        }
    }

    @Test
    fun undoCreatesNothing() {
        resetTestState()
        val scenario = ActivityScenario.launch(QuickAddActivity::class.java)
        try {
            dictate("Call the dentist tomorrow at nine")
            waitForText("Creating in")
            composeRule.onNodeWithTag("quick_add_undo").performClick()
            waitForText("Call the dentist tomorrow at nine")
            assertNoRecordedCall("/tasks", windowMillis = 6_500)
        } finally {
            scenario.close()
        }
    }

    @Test
    fun reviewDraftOpensThePreFilledForm() {
        resetTestState()
        val scenario = ActivityScenario.launch(QuickAddActivity::class.java)
        try {
            dictate("Prepare the quarterly report Friday at 8")
            waitForText("Prepare the quarterly report")
            waitForText("Test Shared")
            assertNoRecordedCall("/tasks")
        } finally {
            scenario.close()
        }
    }

    @Test
    fun backendFailureOpensTheFormWithTheSentenceAsTitle() {
        resetTestState()
        val scenario = ActivityScenario.launch(QuickAddActivity::class.java)
        try {
            dictate("This should fail politely")
            waitForText("Choose project")
            waitForText("This should fail politely")
            assertNoRecordedCall("/tasks")
        } finally {
            scenario.close()
        }
    }

    private fun dictate(text: String) {
        waitForTag("quick_add_text")
        composeRule.onNodeWithTag("quick_add_text").performTextInput(text)
        composeRule.onNodeWithTag("quick_add_send").performClick()
    }

    private fun resetTestState() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        MorningReviewRuntimeClock.setForTests(null)
        File(context.filesDir, "latest_snapshot.json").delete()
        MorningReviewLocalStateStore.fromContext(context).replace(
            MorningReviewLocalState(lastAcknowledgedDate = LocalDate.now(ZoneId.systemDefault()))
        )
        context.getSystemService(NotificationManager::class.java).cancelAll()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            context.getSystemService(AlarmManager::class.java).cancelAll()
        }
        backend.setFailActions(false)
        backend.setFailProjects(false)
        backend.resetCalls()
        val field = AddTaskDependencies::class.java.getDeclaredField("cachedProjectRepository")
        field.isAccessible = true
        field.set(if (Modifier.isStatic(field.modifiers)) null else AddTaskDependencies, null)
        context.getSharedPreferences("buzer_add_task", Context.MODE_PRIVATE).edit().clear().commit()
        readinessDeviceController.grantAll()
    }

    private fun waitForTag(tag: String) = waitFor("tag $tag") { composeRule.onNodeWithTag(tag).assertIsDisplayed() }

    private fun waitForText(text: String) =
        waitFor("text containing $text") { composeRule.onNodeWithText(text, substring = true).assertIsDisplayed() }

    private fun waitFor(description: String, check: () -> Unit) {
        val deadline = SystemClock.elapsedRealtime() + 15_000
        var lastError: Throwable? = null
        while (SystemClock.elapsedRealtime() < deadline) {
            try {
                check()
                return
            } catch (error: Throwable) {
                lastError = error
                SystemClock.sleep(100)
            }
        }
        throw AssertionError("Expected $description", lastError)
    }

    private fun waitForRecordedCall(path: String) {
        val deadline = SystemClock.elapsedRealtime() + 15_000
        var lastCalls = ""
        while (SystemClock.elapsedRealtime() < deadline) {
            lastCalls = runCatching { backend.calls() }.getOrDefault(lastCalls)
            if (lastCalls.contains("\"path\":\"$path\"")) return
            SystemClock.sleep(100)
        }
        fail("Expected backend call $path. Recorded calls: $lastCalls")
    }

    private fun assertNoRecordedCall(path: String, windowMillis: Long = 800) {
        val deadline = SystemClock.elapsedRealtime() + windowMillis
        while (SystemClock.elapsedRealtime() < deadline) {
            val calls = runCatching { backend.calls() }.getOrDefault("")
            check(!calls.contains("\"path\":\"$path\"")) { "Expected no backend call $path. Recorded calls: $calls" }
            SystemClock.sleep(100)
        }
    }
}
