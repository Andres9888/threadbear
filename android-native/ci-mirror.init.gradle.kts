// For GitHub's Android jobs only (gradle-ci.sh passes it): Google's copy of
// Maven Central, tried last. On 1 Dec 2026 Maven Central answered 404 for
// files it has (kotlin-stdlib, guava, gson, the Kotlin plugin's BOM) on two
// runs in a row, and Gradle reports a 404 as "Could not find", which no
// retry caught. A 404 sends Gradle on to the next repository, so with this
// one at the end a Central miss is fetched from the mirror instead.
// settings.gradle.kts stays as it is, so F-Droid's build from source
// uses only the usual repositories.
val centralMirror = "https://maven-central.storage-download.googleapis.com/maven2/"

settingsEvaluated {
    pluginManagement.repositories.maven {
        name = "MavenCentralMirror"
        url = uri(centralMirror)
    }
    dependencyResolutionManagement.repositories.maven {
        name = "MavenCentralMirror"
        url = uri(centralMirror)
    }
}
