package kora

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

var deviceID = regexp.MustCompile(`^[0-9a-f]{32}$`)

func query(pattern string, command string, args ...string) string {
	output, err := exec.Command(command, args...).Output()
	if err != nil {
		return ""
	}
	match := regexp.MustCompile(pattern).FindStringSubmatch(string(output))
	if match == nil {
		return ""
	}
	return match[1]
}

func linux() string {
	for _, path := range []string{"/.dockerenv", "/run/.containerenv"} {
		if _, err := os.Stat(path); err == nil {
			return ""
		}
	}
	for _, path := range []string{"/etc/machine-id", "/var/lib/dbus/machine-id"} {
		data, err := os.ReadFile(path)
		if text := strings.TrimSpace(string(data)); err == nil && deviceID.MatchString(text) {
			return text
		}
	}
	return ""
}

func machine() string {
	switch runtime.GOOS {
	case "darwin":
		return query(`"IOPlatformUUID" = "([^"]+)"`, "/usr/sbin/ioreg", "-rd1", "-c", "IOPlatformExpertDevice")
	case "windows":
		return query(`MachineGuid\s+REG_SZ\s+(\S+)`, "reg", "query", `HKLM\SOFTWARE\Microsoft\Cryptography`, "/v", "MachineGuid")
	default:
		return linux()
	}
}

func random() (string, error) {
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw), nil
}

func saved(folder string) (string, error) {
	path := filepath.Join(folder, ".kora-device")
	data, err := os.ReadFile(path)
	if text := strings.TrimSpace(string(data)); err == nil && deviceID.MatchString(text) {
		return text, nil
	}
	if err != nil && !os.IsNotExist(err) {
		return "", err
	}
	id, err := random()
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(path, []byte(id), 0o600); err != nil {
		return "", &Error{Message: "This machine has no ID and " + path + " could not be saved"}
	}
	return id, nil
}

func (c *Client) DeviceID() (string, error) {
	if id := machine(); id != "" {
		sum := sha256.Sum256([]byte("kora:" + id))
		return hex.EncodeToString(sum[:])[:32], nil
	}
	return saved(c.options.Folder)
}
