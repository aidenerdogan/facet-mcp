// Command interop verifies installed FacetSieve servers over raw stdio.
// Run with go run interop/main.go NODE_ENTRYPOINT PYTHON_CLI VERSION.
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"time"
	"unicode/utf8"
)

const (
	modern       = "2026-07-28"
	legacy       = "2025-11-25"
	protocol     = "io.modelcontextprotocol/protocolVersion"
	capabilities = "io.modelcontextprotocol/clientCapabilities"
	serverInfo   = "io.modelcontextprotocol/serverInfo"
)

type object = map[string]any
type implementation struct {
	name       string
	executable string
	prefix     []string
	node       bool
}

type step struct {
	method string
	params object
	want   any // nil for notifications, int for protocol errors, object for exact results
}

var descriptor = object{
	"name": "orders", "description": "Read order amounts.",
	"inputSchema": object{
		"type": "object", "additionalProperties": false, "required": []any{"n"},
		"properties": object{"n": object{"type": "integer", "minimum": 1.0, "maximum": 3.0}},
	},
}

func manifest() object {
	return object{
		"facetVersion": "1.1", "name": descriptor["name"], "description": descriptor["description"],
		"inputSchema": descriptor["inputSchema"],
		"request": object{
			"method": "GET", "url": "https://fixture.invalid/orders/{n}",
			"apiKeyEnv":  "FIXTURE_KEY",
			"pagination": object{"pageKey": "page", "hasMore": "/more", "maxPages": 2},
		},
		"view": object{
			"list":       object{"pointer": "/rows", "maxItems": 2},
			"fields":     object{"amount": object{"type": "decimal", "pointer": "/PRIVATE_SENTINEL"}},
			"structured": true, "maxBytes": 512,
		},
	}
}

// Keep the two SDK wire profiles explicit. No client library repairs requests
// or normalizes differences in discovery, protocol errors or result metadata.
func script(impl implementation, revision, version string) []step {
	identity := object{"name": impl.name, "version": version}
	var tests []step
	if revision == legacy {
		early := -32600
		if impl.node {
			early = -32022
		}
		tests = append(tests,
			step{"notifications/initialized", nil, nil},
			step{"tools/list", object{}, early},
			step{"initialize", object{
				"protocolVersion": legacy, "capabilities": object{},
				"clientInfo": object{"name": "facetsieve-go-check", "version": "1"},
			}, object{
				"protocolVersion": legacy, "serverInfo": identity,
				"capabilities": object{"tools": object{"listChanged": true}},
			}},
			step{"tools/list", object{}, -32600},
			step{"tools/call", object{"name": "orders", "arguments": object{}}, -32600},
			step{"notifications/initialized", nil, nil},
		)
	} else {
		tests = append(tests,
			step{"tools/list", object{"_meta": object{protocol: modern}}, -32602},
			step{"tools/list", object{"_meta": object{protocol: "2099-01-01", capabilities: object{}}}, -32022},
		)
	}

	params := func(input object) object {
		if revision == modern {
			input["_meta"] = object{protocol: modern, capabilities: object{}}
		}
		return input
	}
	result := func(value object) object {
		if revision == modern {
			value["resultType"] = "complete"
			value["_meta"] = object{serverInfo: identity}
		}
		return value
	}
	listing := result(object{"tools": []any{descriptor}})
	if revision == modern {
		listing["ttlMs"], listing["cacheScope"] = 0.0, "private"
	}
	discover := step{"tools/list", params(object{}), listing}
	tests = append(tests, discover)
	if revision == modern {
		tests = append(tests,
			step{"tools/list", object{"_meta": object{protocol: modern, capabilities: false}}, -32602},
			step{"tools/call", object{"_meta": object{protocol: "2099-01-01", capabilities: object{}},
				"name": "orders", "arguments": object{}}, -32022},
		)
	}
	tests = append(tests,
		step{"tools/call", params(object{"name": "orders", "arguments": nil}), -32602},
		step{"tools/call", params(object{"name": "UNKNOWN_SENTINEL", "arguments": object{}}), -32602},
	)

	// Every argument map is invalid on its own. Never issue an upstream read,
	// even when checking rate limiting or malformed handshake handling.
	bad := []object{{}, {"n": "ARGUMENT_SENTINEL"}, {"n": false}, {"n": 0}, {"n": 4}, {"n": 1.5}}
	for i := 0; i <= 60; i++ {
		text := `{"error":"INVALID_INPUT"}`
		if i == 60 {
			text = `{"error":"BUSY"}`
		}
		failure := result(object{"isError": true, "content": []any{object{"type": "text", "text": text}}})
		if impl.node {
			failure["resultType"] = "complete"
		}
		tests = append(tests, step{"tools/call", params(object{
			"name": "orders", "arguments": bad[i%len(bad)],
		}), failure})
	}
	return append(tests, discover)
}

// encoding/json normally collapses duplicate keys. Read tokens so duplicate
// members, including escaped equivalents, cannot hide additional output.
func readValue(d *json.Decoder, depth int) (any, error) {
	if depth > 32 {
		return nil, errors.New("frame nesting limit")
	}
	token, err := d.Token()
	if err != nil {
		return nil, err
	}
	switch token {
	case json.Delim('{'):
		fields := object{}
		for d.More() {
			raw, err := d.Token()
			key, ok := raw.(string)
			if err != nil || !ok {
				return nil, errors.New("invalid key")
			}
			if _, exists := fields[key]; exists {
				return nil, errors.New("duplicate key")
			}
			fields[key], err = readValue(d, depth+1)
			if err != nil {
				return nil, err
			}
		}
		_, err = d.Token()
		return fields, err
	case json.Delim('['):
		values := []any{}
		for d.More() {
			value, err := readValue(d, depth+1)
			if err != nil {
				return nil, err
			}
			values = append(values, value)
		}
		_, err = d.Token()
		return values, err
	default:
		return token, nil
	}
}

func matches(frame []byte, id int, want any) bool {
	decoder := json.NewDecoder(bytes.NewReader(frame))
	value, err := readValue(decoder, 0)
	if err != nil || !utf8.Valid(frame) {
		return false
	}
	if _, err := decoder.Token(); err != io.EOF {
		return false
	}
	canonical, err := json.Marshal(value)
	if err != nil || bytes.Contains(canonical, []byte("SENTINEL")) {
		return false
	}
	reply, ok := value.(object)
	if !ok || len(reply) != 3 || reply["jsonrpc"] != "2.0" || reply["id"] != float64(id) {
		return false
	}
	if code, protocolError := want.(int); protocolError {
		failure, ok := reply["error"].(object)
		if !ok || failure["code"] != float64(code) {
			return false
		}
		message, ok := failure["message"].(string)
		if !ok || message == "" {
			return false
		}
		for key := range failure {
			if key != "code" && key != "message" && key != "data" {
				return false
			}
		}
		return true
	}
	return reflect.DeepEqual(reply["result"], want)
}

func (impl implementation) command(ctx context.Context, dir string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, impl.executable, append(impl.prefix, args...)...)
	cmd.Dir = dir
	cmd.Env = []string{"FIXTURE_KEY=CREDENTIAL_SENTINEL", "PYTHONDONTWRITEBYTECODE=1"}
	if root := os.Getenv("SystemRoot"); root != "" {
		cmd.Env = append(cmd.Env, "SystemRoot="+root)
	}
	return cmd
}

type byteCounter int64

func (n *byteCounter) Write(p []byte) (int, error) {
	*n += byteCounter(len(p))
	return len(p), nil
}

func exercise(impl implementation, dir, revision, version string) (int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := impl.command(ctx, dir, "serve", filepath.Join(dir, "policy.json"))
	var diagnostics byteCounter
	cmd.Stderr = &diagnostics
	in, err := cmd.StdinPipe()
	if err != nil {
		return 0, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return 0, err
	}
	if err := cmd.Start(); err != nil {
		return 0, err
	}
	defer func() {
		if cmd.ProcessState == nil {
			cancel()
			in.Close()
			out.Close()
			cmd.Wait()
		}
	}()
	encoder := json.NewEncoder(in)
	lines := bufio.NewScanner(out) // The default 64 KiB cap bounds each reply.
	id := 0
	for _, s := range script(impl, revision, version) {
		request := object{"jsonrpc": "2.0", "method": s.method}
		if s.params != nil {
			request["params"] = s.params
		}
		if s.want != nil {
			id++
			request["id"] = id
		}
		if err := encoder.Encode(request); err != nil {
			return 0, errors.New("request write failed")
		}
		if s.want == nil {
			continue
		}
		if !lines.Scan() || !matches(lines.Bytes(), id, s.want) {
			return 0, fmt.Errorf("unexpected or missing %s reply at request %d", s.method, id)
		}
	}
	if err := in.Close(); err != nil {
		return 0, err
	}
	if lines.Scan() || lines.Err() != nil {
		return 0, errors.New("unexpected stdout on shutdown")
	}
	if cmd.Wait() != nil || diagnostics != 0 {
		return 0, errors.New("unclean exit or unexpected stderr")
	}
	return id, nil
}

func preview(impl implementation, dir string) error {
	pages := []string{
		`{"rows":[{"PRIVATE_SENTINEL":19.9900,"secret":"SENTINEL"}],"more":true}`,
		`{"rows":[{"PRIVATE_SENTINEL":0.1234567890123456789}],"more":false}`,
	}
	args := []string{"preview", filepath.Join(dir, "policy.json"), "orders", `{"n":1}`}
	for i, body := range pages {
		path := filepath.Join(dir, fmt.Sprintf("page%d.json", i))
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			return err
		}
		args = append(args, path)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := impl.command(ctx, dir, args...)
	var diagnostics byteCounter
	cmd.Stderr = &diagnostics
	output, err := cmd.Output()
	expected := `[{"amount":"19.9900"},{"amount":"0.1234567890123456789"}]` + "\n"
	if err != nil || string(output) != expected || diagnostics != 0 {
		return errors.New("offline preview failed")
	}
	return nil
}

func run(args []string) error {
	if len(args) != 3 || !filepath.IsAbs(args[0]) || !filepath.IsAbs(args[1]) || args[2] == "" {
		return errors.New("usage: go run interop/main.go ABSOLUTE_NODE_ENTRYPOINT ABSOLUTE_PYTHON_CLI VERSION")
	}
	node := implementation{"facetsieve", "node", []string{args[0]}, true}
	python := implementation{"FacetSieve", args[1], nil, false}
	dir, err := os.MkdirTemp("", "facetsieve-interop-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	policy, err := json.Marshal(manifest())
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, "policy.json"), policy, 0600); err != nil {
		return err
	}
	for _, impl := range []implementation{node, python} {
		for _, revision := range []string{legacy, modern} {
			n, err := exercise(impl, dir, revision, args[2])
			if err != nil {
				return fmt.Errorf("%s %s: %w", impl.name, revision, err)
			}
			fmt.Printf("PASS %s %s %s (%d replies)\n", impl.name, args[2], revision, n)
		}
	}
	if err := preview(node, dir); err != nil {
		return err
	}
	fmt.Println("PASS Node offline two-page decimal preview")
	return nil
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
