// Cross-platform HFS+ / UDZO backend for ../dmg.py.
package main

import (
	"encoding/binary"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"time"

	"github.com/leaanthony/dmg/hfsplus"
	"github.com/leaanthony/dmg/udif"
)

func bundle(path string, executables map[string]bool) (*hfsplus.Entry, error) {
	entries, err := os.ReadDir(path)
	if err != nil {
		return nil, err
	}
	dir := &hfsplus.Entry{Name: filepath.Base(path), Kind: hfsplus.KindDir}
	for _, entry := range entries {
		src := filepath.Join(path, entry.Name())
		child := &hfsplus.Entry{Name: entry.Name(), Kind: hfsplus.KindFile}
		switch {
		case entry.Type()&os.ModeSymlink != 0:
			child.Kind = hfsplus.KindSymlink
			child.Target, err = os.Readlink(src)
			child.Target = filepath.ToSlash(child.Target)
		case entry.IsDir():
			child, err = bundle(src, executables)
		case entry.Type().IsRegular():
			// Windows file modes do not represent POSIX execute permissions.
			if executables[src] {
				child.Mode = 0o755
			}
			child.Data, err = os.ReadFile(src)
		default:
			return nil, fmt.Errorf("unsupported bundle entry: %s", src)
		}
		if err != nil {
			return nil, err
		}
		dir.Children = append(dir.Children, child)
	}
	return dir, nil
}

// Work around two fsck_hfs errors in the pinned writer before computing UDIF
// checksums. It emits one contiguous catalog extent in TN1150 B-tree format.
func fixCatalog(image []byte) {
	be := binary.BigEndian
	header := image[1024:]
	blockSize := int(be.Uint32(header[40:]))
	catalog := image[int(be.Uint32(header[288:]))*blockSize:]
	nodeSize := int(be.Uint16(catalog[32:]))
	// kHFSThreadExists is reserved on folders. The record offset table
	// grows backwards from the end of each leaf node.
	index := be.Uint32(catalog[24:]) // firstLeafNode
	for index != 0 {
		start := int(index) * nodeSize
		node := catalog[start : start+nodeSize]
		count := int(be.Uint16(node[10:]))
		for i := 1; i <= count; i++ {
			key := int(be.Uint16(node[nodeSize-2*i:]))
			record := node[key+2+int(be.Uint16(node[key:])):]
			if be.Uint16(record) == 1 { // kHFSPlusFolderRecord
				record[3] &^= 0x02
			}
		}
		index = be.Uint32(node) // fLink
	}
	// The writer lays out index nodes by level after the leaves but leaves
	// their sibling links unset. Link adjacent nodes of the same height.
	lastLeaf := be.Uint32(catalog[28:])
	total := be.Uint32(catalog[36:])
	for i := lastLeaf + 2; i < total; i++ {
		start := int(i) * nodeSize
		prev, cur := catalog[start-nodeSize:start], catalog[start:start+nodeSize]
		if prev[9] == cur[9] {
			be.PutUint32(prev, i)
			be.PutUint32(cur[4:], i-1)
		}
	}
}

func main() {
	log.SetFlags(0)
	if len(os.Args) < 5 {
		log.Fatal("usage: dmgwriter app output volume executable...")
	}
	executables := make(map[string]bool)
	for _, rel := range os.Args[4:] {
		executables[filepath.Join(os.Args[1], rel)] = true
	}
	app, err := bundle(os.Args[1], executables)
	if err != nil {
		log.Fatal(err)
	}
	image, err := hfsplus.Build(&hfsplus.Volume{
		Name: os.Args[3], CreatedAt: time.Now(),
		Children: []*hfsplus.Entry{
			app,
			{Name: "Applications", Kind: hfsplus.KindSymlink, Target: "/Applications"},
		},
	})
	if err != nil {
		log.Fatal(err)
	}
	fixCatalog(image)
	out, err := os.Create(os.Args[2])
	if err != nil {
		log.Fatal(err)
	}
	err = udif.Build(out, image, "whole disk (Apple_HFS : 0)")
	closeErr := out.Close()
	if err != nil {
		log.Fatal(err)
	}
	if closeErr != nil {
		log.Fatal(closeErr)
	}
}
