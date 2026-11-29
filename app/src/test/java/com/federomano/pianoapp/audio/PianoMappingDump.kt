package com.federomano.pianoapp.audio

import org.junit.Test
import java.io.File

/**
 * Valores de referencia para la versión web (PIA-91): qué muestra, velocidad y volumen usa Kotlin para cada nota,
 * intensidad y nivel de graves. Solo corre si se pide:
 *   GENERAR_LAYOUT_DORADO=1 ./gradlew testDebugUnitTest --tests '*PianoMappingDump*'
 */
class PianoMappingDump {
    @Test
    fun dumpIfAsked() {
        if (System.getenv("GENERAR_LAYOUT_DORADO") != "1") return
        val out = File("../web/src/audio/fixtures").also { it.mkdirs() }
        val rows = ArrayList<String>()
        for (midi in 18..111) for (velocity in listOf(0, 1, 30, 64, 84, 85, 90, 110, 127, 200)) for (bass in -1..3) {
            val p = PianoMapping.pick(midi, velocity, bass)
            rows += "[$midi,$velocity,$bass,${p.sampleNote},${p.loud},${p.rate},${p.gain},\"${p.fileName}\"]"
        }
        File(out, "piano-mapping.json").writeText(rows.joinToString(",\n", "[\n", "\n]\n"))
    }
}
