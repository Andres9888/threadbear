package com.mikerosoft.threadbear.kit

/**
 * A thread's model, effort, pool and login, changed from its picker, which
 * stays open after an effort or a login. A tap is refused while the one
 * before is still being sent, as with any control: it may not go, and what's
 * tapped next is picked with it in mind. Once the server has it, the next
 * goes on its own, and the server and the runner keep them in order.
 */
class ThreadSettings(private val commands: PendingCommands<CommandKey>) {
    private val tapped = HashMap<String, List<ThreadSettingsChange>>()

    /** False when it's refused, and nothing is sent or shown. */
    fun change(threadId: String, change: ThreadSettingsChange, send: suspend () -> String, then: (PendingCommand) -> Unit = {}): Boolean {
        val key = CommandKey.Settings(threadId)
        val last = commands[key]
        if (last is PendingCommand.Sending) return false
        commands.forget(key)
        tapped[threadId] = if (last.holdsChange) tapped[threadId].orEmpty() + change else listOf(change)
        return commands.start(key, send = send, then = then)
    }

    /**
     * What to show on top of the thread's row, oldest first: the last tap, and
     * those before it that its row may not have yet, or they'd come undone.
     */
    fun shown(threadId: String): List<ThreadSettingsChange> =
        if (commands[CommandKey.Settings(threadId)].holdsChange) tapped[threadId].orEmpty() else emptyList()

    /** Unpaired: nothing of the old pairing's stays. */
    fun clear() = tapped.clear()
}
