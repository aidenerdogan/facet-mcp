package main

import "testing"

func TestStrictReply(t *testing.T) {
	want := object{"ok": true}
	cases := []struct {
		frame string
		pass  bool
	}{
		{`{"jsonrpc":"2.0","id":7,"result":{"ok":true}}`, true},
		{`{"jsonrpc":"2.0","id":8,"result":{"ok":true}}`, false},
		{`{"jsonrpc":"2.0","id":7,"result":{"ok":false,"\u006fk":true}}`, false},
		{`{"jsonrpc":"2.0","id":7,"result":{"ok":true,"extra":true}}`, false},
		{`{"jsonrpc":"2.0","id":7,"result":{"ok":true},"extra":null}`, false},
		{`{"jsonrpc":"2.0","id":7,"result":{"ok":true}}{}`, false},
	}
	for i, tc := range cases {
		if matches([]byte(tc.frame), 7, want) != tc.pass {
			t.Fatalf("case %d", i)
		}
	}
}

func TestProtocolErrors(t *testing.T) {
	for i, frame := range []string{
		`{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"Unknown tool"}}`,
		`{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"CREDENTIAL_SENTINEL"}}`,
		`{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"Unknown tool","data":"INPUT_\u0053ENTINEL"}}`,
		`{"jsonrpc":"2.0","id":1,"error":{"code":-32600,"message":"Unknown tool"}}`,
	} {
		if matches([]byte(frame), 1, -32602) != (i == 0) {
			t.Fatalf("case %d", i)
		}
	}
}
