import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("com.google.gms.google-services")
}

// The signing key is made once by the owner with make-key.sh. Losing it means nobody can update the app without removing it first.
val key = Properties().apply { rootProject.file("keystore.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) } }

android {
    namespace = "app.web.sainitalk"
    compileSdk = 34
    defaultConfig { applicationId = "app.web.sainitalk"; minSdk = 26; targetSdk = 34; versionCode = 2; versionName = "1.1" }
    buildFeatures { buildConfig = true }
    signingConfigs {
        if (key.getProperty("password") != null) create("release") {
            storeFile = rootProject.file("sainitalk.jks"); storePassword = key.getProperty("password"); keyAlias = "sainitalk"; keyPassword = key.getProperty("password")
        }
    }
    buildTypes {
        // The debug version talks to the emulators on the computer (adb reverse), never to the family's chat.
        debug { buildConfigField("String", "HOME", "\"http://localhost:5191/\""); buildConfigField("String", "SIREN", "\"http://localhost:5002/demo-saini-talk/us-central1/sirenState\"") }
        release {
            buildConfigField("String", "HOME", "\"https://saini-talk.web.app/\""); buildConfigField("String", "SIREN", "\"https://us-central1-saini-talk.cloudfunctions.net/sirenState\"")
            signingConfig = signingConfigs.findByName("release")
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.0")
    implementation("androidx.fragment:fragment:1.8.1") // Firebase brings one too old for asking permissions
    implementation(platform("com.google.firebase:firebase-bom:33.1.2"))
    implementation("com.google.firebase:firebase-messaging")
    testImplementation("junit:junit:4.13.2")
}
