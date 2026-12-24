package ca.zerodev.kora;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class KoraDevice {
    private String read(String pattern, String... command) {
        try {
            Process process = new ProcessBuilder(command).redirectErrorStream(true).start();
            Matcher matcher = Pattern.compile(pattern).matcher(new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8));
            return matcher.find() ? matcher.group(1) : "";
        } catch (IOException exception) {
            return "";
        }
    }

    private String linux() {
        if (Files.exists(Path.of("/.dockerenv")) || Files.exists(Path.of("/run/.containerenv"))) {
            return "";
        }
        for (String file : List.of("/etc/machine-id", "/var/lib/dbus/machine-id")) {
            try {
                String text = Files.readString(Path.of(file), StandardCharsets.UTF_8).trim();
                if (text.matches("[0-9a-f]{32}")) {
                    return text;
                }
            } catch (IOException exception) {
                continue;
            }
        }
        return "";
    }

    private String machine() {
        String system = System.getProperty("os.name").toLowerCase(Locale.ROOT);
        if (system.startsWith("mac")) {
            return this.read("\"IOPlatformUUID\" = \"([^\"]+)\"", "/usr/sbin/ioreg", "-rd1", "-c", "IOPlatformExpertDevice");
        }
        if (system.startsWith("windows")) {
            return this.read("MachineGuid\\s+REG_SZ\\s+(\\S+)", "reg", "query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid");
        }
        return this.linux();
    }

    String random() {
        byte[] bytes = new byte[16];
        new SecureRandom().nextBytes(bytes);
        return this.hex(bytes);
    }

    private String hex(byte[] bytes) {
        StringBuilder text = new StringBuilder();
        for (byte value : bytes) {
            text.append(String.format("%02x", value));
        }
        return text.toString();
    }

    private String saved(Path folder) {
        Path file = folder.resolve(".kora-device");
        try {
            String text = Files.exists(file) ? Files.readString(file, StandardCharsets.UTF_8).trim() : "";
            if (text.matches("[0-9a-f]{32}")) {
                return text;
            }
            String id = this.random();
            Files.createDirectories(folder);
            Files.writeString(file, id, StandardCharsets.UTF_8);
            return id;
        } catch (IOException exception) {
            throw new KoraException("This machine has no ID and " + file + " could not be saved", exception);
        }
    }

    public String id(Path folder) {
        String machine = this.machine();
        if (machine.isEmpty()) {
            return this.saved(folder);
        }
        try {
            return this.hex(MessageDigest.getInstance("SHA-256").digest(("kora:" + machine).getBytes(StandardCharsets.UTF_8))).substring(0, 32);
        } catch (NoSuchAlgorithmException exception) {
            throw new KoraException("SHA-256 is not available", exception);
        }
    }
}
