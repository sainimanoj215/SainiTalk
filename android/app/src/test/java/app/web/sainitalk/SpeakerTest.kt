package app.web.sainitalk

import org.junit.Assert.assertEquals
import org.junit.Test

/** The emulator has no earpiece, so the choice is tested here. Kinds: 1 earpiece, 2 speaker, 3 wired headset, 7 Bluetooth. */
class SpeakerTest {
    private fun check(where: String, there: List<Int>, want: Int?) = assertEquals("$where $there", want, Speaker.choose(where, there))
    @Test fun phone() { check("ear", listOf(2, 1), 1); check("loud", listOf(2, 1), 2); check("auto", listOf(1, 2), 2) }
    @Test fun headset() { check("ear", listOf(1, 2, 3), 3); check("ear", listOf(1, 2, 3, 7), 7); check("loud", listOf(1, 2, 7), 2); check("auto", listOf(1, 2, 7), 7) }
    @Test fun tablet() { check("ear", listOf(2), null); check("loud", listOf(2), 2) }
}
