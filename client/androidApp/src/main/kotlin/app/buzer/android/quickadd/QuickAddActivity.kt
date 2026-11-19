package app.buzer.android.quickadd

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.lifecycleScope
import app.buzer.android.MainActivity
import app.buzer.android.enforcement.CoordinatorActionResult
import app.buzer.android.enforcement.EnforcementDependencies
import app.buzer.android.tasks.AddTaskDependencies
import app.buzer.android.ui.theme.BuzerTheme
import app.buzer.android.widget.AddTaskWidgetProvider
import app.buzer.shared.diagnostics.AppLog
import app.buzer.shared.model.CreateTaskRequest
import app.buzer.shared.model.QuickAddDraft
import app.buzer.shared.model.QuickAddDraftRequest
import app.buzer.shared.model.QuickAddDraftResponse
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import java.time.ZoneId
import java.util.UUID

/**
 * Voice quick add dialog opened from the home-screen widget. The owner dictates (Gboard Rambler)
 * or types one sentence; a ready draft is created after a countdown, anything else opens the
 * add-task form pre-filled. The countdown runs in lifecycleScope, so it keeps going in the background.
 */
class QuickAddActivity : ComponentActivity() {
    private var state by mutableStateOf<QuickAddState>(QuickAddState.Editing(""))
    private var countdownJob: Job? = null
    private val zoneId: ZoneId get() = ZoneId.systemDefault()

    private suspend fun requestDraft(request: QuickAddDraftRequest): QuickAddDraftResponse =
        EnforcementDependencies.apiClient(applicationContext).quickAddDraft(request)

    private suspend fun createTask(request: CreateTaskRequest): CoordinatorActionResult =
        AddTaskDependencies.createTaskAction(applicationContext)(request)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Dialog themes close on an outside tap, which would silently drop a counting-down task.
        setFinishOnTouchOutside(false)
        // Back while a ready task counts down or is being created leaves the screen like Home does:
        // the dialog goes to the background and the task is still created (spec "Countdown rules").
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (state is QuickAddState.Countdown || state is QuickAddState.Creating) {
                    moveTaskToBack(true)
                } else {
                    finish()
                }
            }
        })
        setContent {
            BuzerTheme {
                Surface(color = MaterialTheme.colorScheme.surface) {
                    QuickAddScreen(state = state, zoneId = zoneId, onEvent = ::dispatch)
                }
            }
        }
    }

    private fun dispatch(event: QuickAddEvent) {
        val (next, effect) = reduceQuickAdd(state, event, zoneId)
        state = next
        if (next is QuickAddState.Countdown && countdownJob?.isActive != true) startCountdown()
        if (next !is QuickAddState.Countdown) countdownJob?.cancel()
        when (effect) {
            null -> Unit
            is QuickAddEffect.RequestDraft -> lifecycleScope.launch { fetchDraft(effect.request) }
            is QuickAddEffect.Create -> lifecycleScope.launch { create(effect.request) }
            is QuickAddEffect.OpenForm -> openForm(effect.draft)
            QuickAddEffect.FinishSoon -> lifecycleScope.launch {
                delay(1_000)
                finish()
            }
        }
    }

    private fun startCountdown() {
        countdownJob = lifecycleScope.launch {
            while (state is QuickAddState.Countdown) {
                delay(1_000)
                dispatch(QuickAddEvent.Tick)
            }
        }
    }

    private suspend fun fetchDraft(request: QuickAddDraftRequest) {
        val event = try {
            val response = requestDraft(request)
            AppLog.info("quick_add draft status=${response.status} textLength=${request.text.length}")
            QuickAddEvent.DraftReceived(response)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Throwable) {
            AppLog.warn("quick_add draft failed type=${error::class.simpleName} message=${error.message}", error)
            QuickAddEvent.DraftFailed
        }
        dispatch(event)
    }

    private suspend fun create(request: CreateTaskRequest) {
        val result = try {
            createTask(request)
        } catch (error: CancellationException) {
            throw error
        } catch (error: Throwable) {
            CoordinatorActionResult.TransportFailure(isConnected = false, message = error.message ?: "create failed")
        }
        AppLog.info("quick_add create result=${result::class.simpleName}")
        dispatch(QuickAddEvent.CreateFinished(result))
    }

    private fun openForm(draft: QuickAddDraft) {
        startActivity(formIntent(this, draft))
        finish()
    }

    companion object {
        const val EXTRA_QUICK_ADD_DRAFT = "app.buzer.extra.QUICK_ADD_DRAFT"
        private val json = Json { ignoreUnknownKeys = true }

        /**
         * Opens the add-task form pre-filled in a new MainActivity on top of whatever the owner has open
         * (no CLEAR_TASK: that would destroy unsaved forms and blockers). The unique data URI keeps the
         * intent from matching an existing task root, so a fresh instance always reads the extras in onCreate.
         */
        internal fun formIntent(context: Context, draft: QuickAddDraft): Intent =
            Intent(context, MainActivity::class.java).apply {
                data = Uri.parse("buzer://quick-add/${UUID.randomUUID()}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                putExtra(AddTaskWidgetProvider.EXTRA_OPEN_ADD_TASK, true)
                putExtra(EXTRA_QUICK_ADD_DRAFT, json.encodeToString(QuickAddDraft.serializer(), draft))
            }

        /** Reads the draft extra written by [formIntent]; null when absent or unreadable. */
        fun draftFrom(intent: Intent?): QuickAddDraft? =
            intent?.getStringExtra(EXTRA_QUICK_ADD_DRAFT)?.let { raw ->
                runCatching { json.decodeFromString(QuickAddDraft.serializer(), raw) }.getOrNull()
            }
    }
}
