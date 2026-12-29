package com.mikerosoft.threadbear.kit

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement

/** Two taps in the model picker, which stays open after the first. */
@OptIn(ExperimentalCoroutinesApi::class)
class ThreadSettingsTest {
    private val login = ThreadSettingsChange(accountId = "codex-main")
    private val model = ThreadSettingsChange(model = SettingsField.Set("gpt-6"))
    private val effort = ThreadSettingsChange(effort = SettingsField.Set("high"))
    private val key = CommandKey.Settings("t1")

    private inner class Phone(scope: TestScope) {
        val server = FakeTransport()
        val row = MutableStateFlow<CommandStatus?>(CommandStatus(CommandState.PENDING))
        val commands = PendingCommands<CommandKey>(scope.backgroundScope, rows = { row }, now = { scope.testScheduler.currentTime })
        val settings = ThreadSettings(commands)
        private val backend = PhoneBackend(server, "x")
        val sent: List<JsonElement?> get() = server.calls.map { it.second["change"] }
        fun tap(change: ThreadSettingsChange) = settings.change("t1", change, send = { backend.update("t1", ThreadChange.Settings(change)) })
    }

    @Test fun aTapWhileOneIsBeingSentIsRefused() = runTest {
        val phone = Phone(this)
        phone.server.connected.value = false
        assertTrue(phone.tap(login))
        advanceTimeBy(5_000)
        assertFalse(phone.tap(model))
        assertEquals(listOf(login), phone.settings.shown("t1"))
        phone.server.connected.value = true
        runCurrent()
        assertEquals(listOf<JsonElement?>(login.json), phone.sent)
        assertIs<PendingCommand.Queued>(phone.commands[key])
    }

    @Test fun onceTheServerHasOneTheNextGoesOnItsOwnAndBothShow() = runTest {
        val phone = Phone(this)
        phone.tap(login)
        runCurrent()
        assertTrue(phone.tap(model))
        assertEquals(listOf(login, model), phone.settings.shown("t1"))
        runCurrent()
        assertEquals(listOf<JsonElement?>(login.json, model.json), phone.sent)
        // The last done, and a moment for the row to have them: nothing's left on top of it.
        phone.row.value = CommandStatus(CommandState.DONE)
        runCurrent()
        assertEquals(listOf(login, model), phone.settings.shown("t1"))
        advanceTimeBy(3_001)
        assertEquals(emptyList(), phone.settings.shown("t1"))
        phone.tap(effort)
        assertEquals(listOf(effort), phone.settings.shown("t1"))
    }

    @Test fun afterOneThatCouldntBeSentTheNextGoes() = runTest {
        val phone = Phone(this)
        phone.server.connected.value = false
        phone.tap(login)
        advanceTimeBy(15_001)
        assertEquals(PendingCommand.Failed(null, PendingCommand.OUT_OF_REACH), phone.commands[key])
        assertEquals(emptyList(), phone.settings.shown("t1"))
        phone.server.connected.value = true
        assertTrue(phone.tap(model))
        assertEquals(listOf(model), phone.settings.shown("t1"))
        advanceTimeBy(1_000)
        assertEquals(listOf<JsonElement?>(model.json), phone.sent)
    }
}
