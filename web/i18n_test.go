package web

import (
	"os/exec"
	"regexp"
	"strings"
	"testing"

	"github.com/rom/lords_of_the_lowlands/internal/game"
	"github.com/rom/lords_of_the_lowlands/internal/levels"
)

// The server names ages, units, buildings, technologies and campaign levels
// in English; every one needs a Swedish text in js/lang/sv.js.
func TestSwedishNames(t *testing.T) {
	b, err := files.ReadFile("js/lang/sv.js")
	if err != nil {
		t.Fatal(err)
	}
	have := map[string]bool{}
	for _, m := range regexp.MustCompile(`(?m)^  '((?:[^'\\]|\\.)*)': '`).FindAllStringSubmatch(string(b), -1) {
		have[strings.ReplaceAll(m[1], `\'`, `'`)] = true
	}
	need := func(texts ...string) {
		for _, s := range texts {
			if s != "" && !have[s] {
				t.Errorf("no Swedish for %q", s)
			}
		}
	}
	for _, a := range game.Ages {
		need(a.Name, a.Years, a.Desc)
	}
	d := game.AllDefs()
	for _, u := range d.Units {
		need(u.Name, u.Desc)
	}
	for _, v := range d.Buildings {
		need(v.Name, v.Desc)
	}
	for _, names := range d.BuildingNames {
		for _, n := range names {
			need(n)
		}
	}
	for _, v := range d.Techs {
		need(v.Name, v.Desc)
	}
	for _, v := range d.Resources {
		need(v.Name)
	}
	for _, l := range levels.Campaign() {
		need(l.Name, l.Description)
	}
}

// TestSwedishTexts runs tools/i18n.test.mjs, which checks the texts in the
// client itself. It needs Node.
func TestSwedishTexts(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node is not installed")
	}
	if out, err := exec.Command(node, "--test", "../tools/i18n.test.mjs").CombinedOutput(); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
}
